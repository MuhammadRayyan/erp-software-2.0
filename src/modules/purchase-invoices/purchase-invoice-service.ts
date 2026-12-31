import { assertHasLines } from "@/modules/documents/document-lines";
import { lateBill, supplierDateSql, type LateBill } from "./late-bill";
import { makeRoom, paymentsOnlyFor, putBack, type RoomMade } from "@/modules/settlement/paid-document-edit";
import { EditQuestionError, type EditAnswers } from "@/modules/documents/edit-question";
import { chosenVoidDay, earliestInvoiceVoid, laterOf, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { supplierPaperNameSql } from "@/modules/documents/record-names";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { countEdits, keepVersion } from "@/modules/history/history-service";
import { LinkedError } from "@/lib/document-links";
import { REFUND_OR_CANCEL } from "@/lib/undo-words";
import { payCopyFromOriginal } from "@/modules/settlement/copy-credit";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor } from "@/modules/payment-terms/terms";
import { assertUnchanged } from "@/modules/shared/record-version";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { returnChequesOfCopy } from "@/modules/banking/invoice-cheques";
import { linkBillScanInTransaction } from "@/modules/bill-scans/bill-scan-links";
import { syncPurchaseOrderBilling } from "@/modules/purchase-orders/order-billing";
import { assertCanBeInvoiced, assertDeliveriesKeepParty, assertDeliveriesOfOrder, deliveryVoidBlock, holdDeliveryLines, listInvoiceDeliveries, logDeliveries, moveDeliveriesToOrder, putOnInvoice, releaseDeliveries, returnDeliveries, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { billItemAccounts, onDueSide } from "@/modules/inventory/billed-goods";
import { coverDifferences } from "@/modules/inventory/paper-goods";
import { settleStock } from "@/modules/inventory/stock-settling";
import { revalueReceiptsFromBill, type ReceiptRevaluation } from "@/modules/inventory/goods-receipt-service";
import { keptRecords } from "@/modules/documents/engine/kept-records";
import { assertInvoiceEditable, invoiceEditLock } from "@/modules/documents/engine/invoice-edit-lock";
import { invoiceLineProjects, moveNotesWithInvoice } from "@/modules/documents/engine/note-project";
import { assertEditBillsOnce, assertKnowsJob, invoiceJob, purchaseInvoiceLinks } from "@/modules/documents/engine/job-documents";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { cancelledWithNotes, notFullyCredited, PURCHASE_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { assertNoteNotNeeded, assertNotesStillFit, listInvoiceNotes, notesCancelling, notesOnInvoice, noteVoidBlock, PURCHASE_NOTES } from "@/modules/documents/engine/invoice-notes";
import { linkProformaToInvoice, PURCHASE_PROFORMA_SIDE, unlinkProformasOfInvoice } from "@/modules/proformas/proforma-engine";
import { assignLineUnits } from "@/modules/units-of-measure/line-units";
import { assertMutationPermission, assertPostDraftPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { getPurchaseSettlement } from "./purchase-balance";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { purchaseInvoiceLines, purchaseInvoices, suppliers } from "@/core/db/business-schema";
import {     quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { allocateDocumentNumber, assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { settleDebitedGoods } from "@/modules/accounting/services/debit-note-posting-service";
import { bookedStockDifferences, isCoverDifference, postPurchaseInvoice, stockDifferenceEntries, stockDifferenceNotes, type BookedStockDifference } from "@/modules/accounting/services/purchase-invoice-posting-service";
import {
  describeAmendment,
  keepLineIds,
  postingChangeBetween,
  takeBackPosting,
  type DocumentSnapshot,
} from "@/modules/accounting/services/posting-amendment-service";
import { effectiveProjectId, validateProjectReferences } from "@/modules/projects/project-validation";
import { moveTaxEntriesToProjects, renameTaxEntryParty, replaceTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked, isVatDateLocked } from "@/modules/tax/tax-lock-service";
import { assertDateNotLocked, isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { purchaseInvoiceInputSchema, type PurchaseInvoiceInput } from "./purchase-invoice-input";
import type { ListSortDir } from "@/lib/list-query-params";
import {
  amountSearch,
  buildLikePattern,
  clampPositiveInt,
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  pushInvoiceStatusConditions,
  resolveSortSql,
  type InvoiceListSummary,
} from "@/modules/shared/list-query-helpers";
import { convertDocumentLinesToBase, minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { getBaseCurrency, getCurrency, partyStartCurrency } from "@/modules/currency/currency";
import { typedRateNote } from "@/modules/currency/rates";
import { correctedCopyRate, moveToRate, rateOfPostedEdit, rememberTypedRate, resolveRateSnapshot } from "@/modules/currency/validation";
import { calculateLines, calculationVersionFor, postedLinesOf, totalsForLines, type StoredLine, documentDiscountLineFields, documentDiscountOf, saveDocumentDiscountHeader, saveDocumentSections } from "@/modules/accounting/services/document-line-calculator";
import { getSupplierUnallocatedCredit, supplierPaymentConfig, type SupplierUnallocatedPrepayment } from "@/modules/supplier-payments/supplier-payment-service";
import { takeBackClosedRests } from "@/modules/settlement/closed-rest-service";
import { coverWithSourceNotes } from "@/modules/settlement/note-credit";
import { applySettlementCredit } from "@/modules/settlement/settlement-service";
import { paymentStatusOf, type PaymentStatus } from "@/modules/shared/payment-status";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getCustomFieldValuesForEntities, saveLineCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { saveDocumentExtrasInTransaction } from "@/modules/documents/document-extras";
import { evaluateApprovalRequirement, recordPendingApprovalInTransaction } from "@/modules/approvals/approval-policy";
import { addDaysIso, validIsoDate } from "@/core/dates";

export type PurchaseInvoiceStatus = "draft" | "pending_approval" | "posted" | "void";
export type PurchasePaymentStatus = PaymentStatus;
export type PurchaseInvoiceIntent = "draft" | "submit_approval" | "post";

export function paidForPurchaseInvoice(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) {
  return getPurchaseSettlement(sqlite, invoiceId)?.foreignMinor ?? 0;
}


/** Another live bill of the same supplier, date and amount, when one of the two has no supplier number to tell them apart. A hint, never a refusal. */
function sameBill(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) {
  return sqlite.prepare(`
    SELECT si.id, ${purchaseDocumentNameSql("si")} AS name FROM purchase_invoices this
    INNER JOIN purchase_invoices si ON si.supplier_id = this.supplier_id AND si.id <> this.id AND COALESCE(si.supplier_invoice_date, si.invoice_date) = COALESCE(this.supplier_invoice_date, this.invoice_date)
      AND si.total_minor = this.total_minor AND si.currency_code = this.currency_code
    WHERE this.id = ? AND this.document_status <> 'void' AND si.document_status <> 'void' AND this.total_minor <> 0
      AND (TRIM(this.supplier_invoice_number) = '' OR TRIM(si.supplier_invoice_number) = '')
      AND COALESCE(this.replaces_invoice_id, '') <> si.id AND COALESCE(si.replaces_invoice_id, '') <> this.id AND ${notFullyCredited(PURCHASE_ORDER_SIDE)}
    ORDER BY si.created_at LIMIT 1
  `).get(invoiceId) as { id: string; name: string } | undefined;
}

/** A void bill, or one its debit notes cancel in full, no longer holds its number: a corrected copy takes it over. */
function assertSupplierInvoiceNumberAvailable(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  supplierId: string,
  supplierInvoiceNumber: string,
  excludeInvoiceId?: string,
) {
  // A till receipt has none; `sameBill` hints at one entered twice.
  if (!supplierInvoiceNumber.trim()) return;
  const duplicate = sqlite.prepare(`
    SELECT si.id, si.internal_number FROM purchase_invoices si
    WHERE si.supplier_id = ? AND upper(trim(si.supplier_invoice_number)) = upper(trim(?))
      AND si.document_status <> 'void' AND ${notFullyCredited(PURCHASE_ORDER_SIDE)} AND (? IS NULL OR si.id <> ?)
    LIMIT 1
  `).get(supplierId, supplierInvoiceNumber, excludeInvoiceId ?? null, excludeInvoiceId ?? null) as {
    id: string;
    internal_number: string;
  } | undefined;
  if (duplicate) {
    throw new LinkedError(`Supplier invoice number ${supplierInvoiceNumber.trim()} is already on ${duplicate.internal_number}.`, [{ number: duplicate.internal_number, path: `purchases/invoices/${duplicate.id}` }]);
  }
}

/**
 * After a debit note on the bill was voided or reduced (call inside its
 * transaction): a bill that counts again can't share its supplier's number with
 * the corrected copy that took it over.
 */
export function assertBillStillHoldsNumber(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string | null | undefined) {
  if (!invoiceId) return;
  const bill = sqlite.prepare(`SELECT si.supplier_id AS supplierId, si.supplier_invoice_number AS number FROM purchase_invoices si
    WHERE si.id = ? AND si.document_status = 'posted' AND ${notFullyCredited(PURCHASE_ORDER_SIDE)}`).get(invoiceId) as { supplierId: string; number: string } | undefined;
  if (bill) assertSupplierInvoiceNumberAvailable(sqlite, bill.supplierId, bill.number, invoiceId);
}

import { drizzle } from "drizzle-orm/better-sqlite3";
import * as businessSchema from "@/core/db/business-schema";
import { formatDate, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { linePartInput } from "@/modules/documents/line-part";

function insertLines(
  dbOrSqlite: ReturnType<typeof getBusinessDb>["db"] | ReturnType<typeof getBusinessDb>["sqlite"],
  invoiceId: string,
  lines: StoredLine[],
) {
  if (lines.length === 0) return;
  const db = "insert" in dbOrSqlite ? dbOrSqlite : drizzle(dbOrSqlite, { schema: businessSchema });
  const linesArray = lines.map((line) => ({
    id: line.id,
    purchaseInvoiceId: invoiceId,
    description: line.description,
    descriptionRich: storedFormattedDescription(line),
    quantityMicros: line.quantityMicros,
    unitPriceMinor: line.unitPriceMinor,
    discountType: (line.discountType as "none" | "percentage" | "fixed") || "none",
    discountValue: line.discountValue || "0",
    expenseAccountId: line.expenseAccountId,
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
  db.insert(purchaseInvoiceLines).values(linesArray).run();
  assignLineUnits(db, "purchase_invoice_lines", "purchase_invoice_id", invoiceId);
}


/** Lines without an item keep a unit chosen for them (e.g. the uploaded bill's), when it is an active unit. */
function applyChosenLineUnits(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, lines: { itemId?: string; unitId?: string }[]) {
  const update = sqlite.prepare(`
    UPDATE purchase_invoice_lines SET unit_id = ?
    WHERE purchase_invoice_id = ? AND position = ? AND item_id IS NULL
      AND EXISTS (SELECT 1 FROM units_of_measure WHERE id = ? AND is_active = 1)`);
  lines.forEach((line, index) => {
    if (line.unitId && !line.itemId) update.run(line.unitId, invoiceId, index, line.unitId);
  });
}

const PURCHASE_SETTLEMENT_CTE = `
  payment_alloc AS (
    SELECT spa.purchase_invoice_id AS invoice_id,
      SUM(COALESCE(spa.foreign_amount_allocated, spa.amount_minor)) AS foreign_minor
    FROM supplier_payment_allocations spa
    INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted'
    GROUP BY spa.purchase_invoice_id
  ),
  debit_alloc AS (
    SELECT dna.purchase_invoice_id AS invoice_id,
      SUM(dna.amount_minor) AS foreign_minor,
      SUM(CASE WHEN dn.purchase_invoice_id = dna.purchase_invoice_id THEN dna.amount_minor ELSE 0 END) AS own_minor
    FROM debit_note_allocations dna
    INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
    GROUP BY dna.purchase_invoice_id
  )
`;

const PURCHASE_PAID_FOREIGN_EXPR = "COALESCE(pa.foreign_minor, 0) + COALESCE(da.foreign_minor, 0)";
/** Payments and credit from elsewhere; debit notes on the bill itself lower the balance but pay nothing (`paymentStatusOf`). */
const PURCHASE_PAYMENTS_FOREIGN_EXPR = "COALESCE(pa.foreign_minor, 0) + COALESCE(da.foreign_minor, 0) - COALESCE(da.own_minor, 0)";

export type PurchaseInvoiceListFilters = {
  status?: string;
  q?: string;
  /** Filter to one supplier. */
  supplierId?: string;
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
 * Paginated purchase-invoice list result. The rows slice contains just the
 * rows for the requested page; `total` is the filtered count across matching rows.
 */
export type PaginatedPurchaseInvoices = {
  rows: (ReturnType<typeof listPurchaseInvoices>[number] & { cancelledWithNote: boolean })[];
  total: number;
  summary: InvoiceListSummary;
  /** 1-indexed page number actually returned (clamped to the last valid page). */
  page: number;
  /** Rows per page that were requested. */
  pageSize: number;
  /** Total number of pages computed from `total` / `pageSize`. */
  totalPages: number;
};

function buildPurchaseInvoiceWhere(
  filters: PurchaseInvoiceListFilters | undefined,
  businessToday: string,
) {
  const conditions: string[] = [];
  const values: Array<string | number> = [];
  const scopedSupplierId = filters?.supplierId?.trim() || undefined;
  if (scopedSupplierId) {
    conditions.push("pi.supplier_id = ?");
    values.push(scopedSupplierId);
  }
  const projectId = filters?.projectId?.trim();
  if (projectId) {
    conditions.push(
      "(EXISTS (SELECT 1 FROM purchase_invoice_lines pil WHERE pil.purchase_invoice_id = pi.id AND COALESCE(pil.project_id, pi.project_id) = ?) OR (pi.project_id = ? AND NOT EXISTS (SELECT 1 FROM purchase_invoice_lines pil WHERE pil.purchase_invoice_id = pi.id)))",
    );
    values.push(projectId, projectId);
  }
  const { unposted } = pushInvoiceStatusConditions(filters?.status, {
    tableAlias: "pi",
    allocatedExpr: PURCHASE_PAID_FOREIGN_EXPR,
    paymentsExpr: PURCHASE_PAYMENTS_FOREIGN_EXPR,
    businessToday,
    conditions,
    values,
  });
  const likePattern = buildLikePattern(filters?.q);
  if (likePattern) {
    const amount = amountSearch(filters?.q, ["pi.total_minor"], "(SELECT minor_unit FROM currencies WHERE code = pi.currency_code)");
    conditions.push(
      // The bill number, supplier, supplier's invoice no., reference, subject, the order it is part of or the total.
      "(lower(pi.internal_number) LIKE ? ESCAPE '\\' OR lower(s.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(pi.supplier_invoice_number, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(pi.reference, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE((SELECT po.order_number FROM purchase_orders po WHERE po.id = pi.purchase_order_id), '')) LIKE ? ESCAPE '\\' OR lower(CONCAT_WS(' ', pi.subject, pi.draft_number)) LIKE ? ESCAPE '\\'" + (amount ? ` OR ${amount.sql})` : ")"),
    );
    values.push(likePattern, likePattern, likePattern, likePattern, likePattern, likePattern, ...(amount?.values ?? []));
  }
  const dateFrom = validIsoDate(filters?.from);
  const dateTo = validIsoDate(filters?.to);
  if (dateFrom) {
    conditions.push(`${supplierDateSql("pi")} >= ?`);
    values.push(dateFrom);
  }
  if (dateTo) {
    conditions.push(`${supplierDateSql("pi")} <= ?`);
    values.push(dateTo);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, values, unposted };
}

export function listPurchaseInvoiceFilterOptions(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const supplierRows = sqlite
    .prepare(
      `SELECT DISTINCT s.id, s.name
       FROM suppliers s
       INNER JOIN purchase_invoices pi ON pi.supplier_id = s.id
       ORDER BY s.name ASC`,
    )
    .all() as Array<{ id: string; name: string }>;
  const projectRows = sqlite
    .prepare(
      `SELECT p.id, p.name
       FROM projects p
       WHERE EXISTS (SELECT 1 FROM purchase_invoices pi WHERE pi.project_id = p.id)
          OR EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.project_id = p.id)
       ORDER BY p.name ASC`,
    )
    .all() as Array<{ id: string; name: string }>;
  return {
    suppliers: supplierRows.map((s) => [s.id, s.name] as [string, string]),
    projects: projectRows.map((p) => [p.id, p.name] as [string, string]),
  };
}

/**
 * Paginated list of purchase invoices with SQL filtering, sorting, and
 * DB-wide multi-currency totals across all matching rows.
 */
export function listPurchaseInvoicesPaginated(
  businessId: string,
  userId: string,
  filters: PurchaseInvoiceListFilters & { page?: number; pageSize?: number } = {},
): PaginatedPurchaseInvoices {
  const { sqlite } = getBusinessDb(businessId, userId);
  const page = clampPositiveInt(filters.page, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampPositiveInt(filters.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);
  const businessToday = getBusinessTodayIso();
  const { where, values, unposted } = buildPurchaseInvoiceWhere(filters, businessToday);

  const unfilteredRow = sqlite.prepare("SELECT COUNT(*) AS total FROM purchase_invoices").get() as { total: number };
  const summaryRows = sqlite
    .prepare(`
      WITH ${PURCHASE_SETTLEMENT_CTE}
      SELECT
        pi.currency_code,
        cur.minor_unit AS currency_minor_unit,
        COUNT(*) AS row_count,
        SUM(CASE WHEN pi.document_status = 'posted' THEN 1 ELSE 0 END) AS posted_count,
        SUM(CASE WHEN ? = 1 OR pi.document_status = 'posted' THEN pi.total_minor ELSE 0 END) AS total_minor,
        SUM(CASE WHEN pi.document_status = 'posted' THEN MAX(0, pi.total_minor - (${PURCHASE_PAID_FOREIGN_EXPR})) ELSE 0 END) AS balance_minor,
        SUM(CASE WHEN pi.document_status = 'posted' AND pi.total_minor > (${PURCHASE_PAID_FOREIGN_EXPR}) AND pi.due_date < ? THEN 1 ELSE 0 END) AS overdue_count
      FROM purchase_invoices pi
      INNER JOIN suppliers s ON s.id = pi.supplier_id
      INNER JOIN currencies cur ON cur.code = pi.currency_code
      LEFT JOIN payment_alloc pa ON pa.invoice_id = pi.id
      LEFT JOIN debit_alloc da ON da.invoice_id = pi.id
      ${where}
      GROUP BY pi.currency_code, cur.minor_unit
      ORDER BY pi.currency_code ASC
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
  const rows = listPurchaseInvoices(businessId, userId, { ...filters, take: pageSize, skip: offset });
  const cancelled = cancelledWithNotes(sqlite, PURCHASE_ORDER_SIDE, rows.map((row) => row.id));
  return { rows: rows.map((row) => ({ ...row, cancelledWithNote: cancelled.has(row.id) })), total: filteredTotal, summary, page: effectivePage, pageSize, totalPages: maxPage };
}

/** List purchase invoices, optionally filtered (one supplier, status, dates, a page). */
export function listPurchaseInvoices(
  businessId: string,
  userId: string,
  filters?: PurchaseInvoiceListFilters,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const businessToday = getBusinessTodayIso();
  const { where, values } = buildPurchaseInvoiceWhere(filters, businessToday);
  const sortColumns: Record<string, string> = {
    internal_number: purchaseDocumentNameSql("pi"),
    supplier_name: "s.name",
    ourNumber: "pi.internal_number",
    orderNumber: "COALESCE((SELECT po.order_number FROM purchase_orders po WHERE po.id = pi.purchase_order_id), '')",
    date: supplierDateSql("pi"),
    due: "pi.due_date",
    total: "pi.total_minor",
    balance: `CASE WHEN pi.document_status = 'posted' THEN MAX(0, pi.total_minor - (${PURCHASE_PAID_FOREIGN_EXPR})) ELSE 0 END`,
    document: "pi.document_status",
    payment: `CASE WHEN pi.document_status <> 'posted' THEN 5 WHEN pi.total_minor <= (${PURCHASE_PAID_FOREIGN_EXPR}) THEN 4 WHEN pi.due_date < '${businessToday}' THEN 1 WHEN (${PURCHASE_PAYMENTS_FOREIGN_EXPR}) > 0 THEN 2 ELSE 3 END`,
  };
  const orderByClause = resolveSortSql(
    filters?.sort,
    filters?.dir,
    sortColumns,
    `${supplierDateSql("pi")} DESC, pi.created_at DESC, pi.rowid DESC`,
  );
  const limitClause = filters?.take !== undefined && Number.isFinite(filters.take) && filters.take >= 0 ? `LIMIT ${Math.floor(filters.take)}` : "";
  const offsetClause = filters?.skip !== undefined && Number.isFinite(filters.skip) && filters.skip >= 0 ? `OFFSET ${Math.floor(filters.skip)}` : "";
  const pagination = `${limitClause} ${offsetClause}`.trim();
  const rows = sqlite.prepare(`
    WITH ${PURCHASE_SETTLEMENT_CTE},
    inv_projects AS (
      SELECT l.purchase_invoice_id AS invoice_id,
        GROUP_CONCAT(DISTINCT COALESCE(l.project_id, pi2.project_id)) AS project_ids
      FROM purchase_invoice_lines l
      INNER JOIN purchase_invoices pi2 ON pi2.id = l.purchase_invoice_id
      GROUP BY l.purchase_invoice_id
    )
    SELECT pi.*, s.name AS supplier_name, cur.minor_unit AS currency_minor_unit,
      (SELECT po.order_number FROM purchase_orders po WHERE po.id = pi.purchase_order_id) AS order_number,
      COALESCE(ip.project_ids, pi.project_id) AS project_ids,
      (${PURCHASE_PAID_FOREIGN_EXPR}) AS paid_minor,
      (${PURCHASE_PAYMENTS_FOREIGN_EXPR}) AS payments_minor
    FROM purchase_invoices pi
    INNER JOIN suppliers s ON s.id = pi.supplier_id
    INNER JOIN currencies cur ON cur.code = pi.currency_code
    LEFT JOIN payment_alloc pa ON pa.invoice_id = pi.id
    LEFT JOIN debit_alloc da ON da.invoice_id = pi.id
    LEFT JOIN inv_projects ip ON ip.invoice_id = pi.id
    ${where}
    ORDER BY ${orderByClause}
    ${pagination}
  `).all(...values) as {
    id: string; internal_number: string; supplier_id: string; supplier_name: string;
    supplier_invoice_number: string; invoice_date: string; supplier_invoice_date: string | null; due_date: string;
    reference: string | null; purchase_order_id: string | null; order_number: string | null; project_id: string | null;
    project_ids: string | null; document_status: PurchaseInvoiceStatus; subtotal_minor: number;
    tax_minor: number; total_minor: number; base_total_minor: number; currency_code: string; currency_minor_unit: number;
    exchange_rate_to_base: string; exchange_rate_date: string; exchange_rate_source: string;
    created_at: string; updated_at: string; paid_minor: number; payments_minor: number;
  }[];
  const referencedProjectIds = Array.from(
    new Set(rows.flatMap((row) => row.project_ids?.split(",").filter(Boolean) ?? [])),
  );
  const projectById = new Map<string, string>();
  if (referencedProjectIds.length > 0) {
    const placeholders = referencedProjectIds.map(() => "?").join(", ");
    const projects = sqlite
      .prepare(`SELECT id, name FROM projects WHERE id IN (${placeholders})`)
      .all(...referencedProjectIds) as { id: string; name: string }[];
    for (const project of projects) projectById.set(project.id, project.name);
  }
  return rows.map((row) => {
    const projectIds = row.project_ids?.split(",").filter(Boolean) ?? [];
    return {
      ...row,
      // The date on the paper; the books may have it later.
      invoice_date: row.supplier_invoice_date ?? row.invoice_date,
      projectIds,
      projectNames: projectIds.map((id) => projectById.get(id) ?? id),
      balanceMinor: row.document_status === "posted" ? Math.max(0, row.total_minor - row.paid_minor) : 0,
      paymentStatus: paymentStatusOf({ documentStatus: row.document_status, totalMinor: row.total_minor, settledMinor: row.paid_minor, ownNotesMinor: row.paid_minor - row.payments_minor, dueDate: row.due_date }),
    };
  });
}

export function getPurchaseInvoice(businessId: string, userId: string, invoiceId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ invoice: purchaseInvoices, supplier: suppliers }).from(purchaseInvoices).innerJoin(suppliers, eq(suppliers.id, purchaseInvoices.supplierId)).where(eq(purchaseInvoices.id, invoiceId)).get();
  if (!header) return null;
  const lines = context.db.select().from(purchaseInvoiceLines).where(eq(purchaseInvoiceLines.purchaseInvoiceId, invoiceId)).orderBy(asc(purchaseInvoiceLines.position)).all();
  const lineAccountIds = [...new Set(lines.map(l => l.expenseAccountId))];
  const lineTaxCodeIds = [...new Set(lines.map(l => l.taxCodeId))];
  const lineItemIds = [...new Set(lines.map(l => l.itemId).filter(Boolean))] as string[];
  const projectIds = [...new Set([header.invoice.projectId, ...lines.map(l => l.projectId)].filter(Boolean))] as string[];

  const accounts = lineAccountIds.length > 0
    ? context.sqlite.prepare(`SELECT id, name, type FROM accounts WHERE id IN (${lineAccountIds.map(() => '?').join(',')})`).all(...lineAccountIds) as { id: string; name: string; type: string }[]
    : [];
  const taxes = lineTaxCodeIds.length > 0
    ? context.sqlite.prepare(`SELECT id, name, rate_basis_points FROM tax_codes WHERE id IN (${lineTaxCodeIds.map(() => '?').join(',')})`).all(...lineTaxCodeIds) as { id: string; name: string; rate_basis_points: number }[]
    : [];
  const projects = projectIds.length > 0
    ? context.sqlite.prepare(`SELECT id, code, name FROM projects WHERE id IN (${projectIds.map(() => '?').join(',')})`).all(...projectIds) as { id: string; code: string; name: string }[]
    : [];
  const itemRows = lineItemIds.length > 0
    ? context.sqlite.prepare(`SELECT id, sku, name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit_name, item_type AS itemType, track_stock AS trackStock FROM inventory_items WHERE id IN (${lineItemIds.map(() => '?').join(',')})`).all(...lineItemIds) as { id: string; sku: string | null; name: string; unit_name: string; itemType: string; trackStock: number }[]
    : [];

  const accountById = new Map(accounts.map((row) => [row.id, row]));
  const taxById = new Map(taxes.map((row) => [row.id, row]));
  const projectById = new Map(projects.map((row) => [row.id, row]));
  const itemById = new Map(itemRows.map((item) => [item.id, item]));
  const paidMinor = paidForPurchaseInvoice(context.sqlite, invoiceId);
  const payments = context.sqlite.prepare(`SELECT sp.id, sp.payment_number, sp.date, sp.reference, spa.id AS allocation_id, spa.amount_minor AS allocated_minor FROM supplier_payment_allocations spa INNER JOIN supplier_payments sp ON sp.id = spa.payment_id WHERE spa.purchase_invoice_id = ? AND sp.document_status = 'posted' ORDER BY sp.date DESC, sp.created_at DESC`).all(invoiceId) as { id: string; payment_number: string; date: string; reference: string | null; allocated_minor: number; allocation_id: string }[];
  const debitNotes = listInvoiceNotes(context.sqlite, PURCHASE_NOTES, invoiceId);
  const cancelledBy = header.invoice.documentStatus === "posted" ? notesCancelling(debitNotes, header.invoice.totalMinor) : [];
  const ownNotes = notesOnInvoice(debitNotes);
  const journal = context.sqlite.prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'purchase_invoice' AND source_id = ?").get(invoiceId) as { id: string; entry_number: string } | undefined;
  const reversalJournal = context.sqlite.prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'purchase_invoice_void' AND source_id = ?").get(invoiceId) as { id: string; entry_number: string } | undefined;
  const order = header.invoice.purchaseOrderId ? context.sqlite.prepare("SELECT id, order_number, status FROM purchase_orders WHERE id = ?").get(header.invoice.purchaseOrderId) as { id: string; order_number: string; status: string } | undefined : undefined;
  // Stock on the bill is received once posted goods receipts (against the bill or its order) cover every item. What it booked as a cost is in no stock.
  const billedByItem = new Map<string, number>();
  for (const line of lines) if (line.itemId && itemById.get(line.itemId)?.trackStock && accountById.get(line.expenseAccountId)?.type !== "expense") billedByItem.set(line.itemId, (billedByItem.get(line.itemId) ?? 0) + line.quantityMicros);
  const receivedByItem = new Map(
    (context.sqlite.prepare(
      `SELECT grl.item_id, SUM(grl.quantity_micros) AS received_micros FROM goods_receipt_lines grl
       INNER JOIN goods_receipts gr ON gr.id = grl.goods_receipt_id AND gr.document_status = 'posted'
       WHERE gr.purchase_invoice_id = ? OR (? IS NOT NULL AND gr.purchase_order_id = ?)
       GROUP BY grl.item_id`
    ).all(invoiceId, header.invoice.purchaseOrderId ?? null, header.invoice.purchaseOrderId ?? null) as { item_id: string; received_micros: number }[]).map((row) => [row.item_id, row.received_micros])
  );
  const goodsReceived = billedByItem.size ? [...billedByItem].every(([itemId, quantity]) => (receivedByItem.get(itemId) ?? 0) >= quantity) : null;
  const lineCustomFieldsMap = getCustomFieldValuesForEntities(
    businessId,
    userId,
    "purchase_invoice_line",
    lines.map((l) => l.id),
  );
  return {
    ...header,
    project: header.invoice.projectId ? projectById.get(header.invoice.projectId) ?? null : null,
    lines: lines.map((line) => {
      const projectId = effectiveProjectId(line.projectId, header.invoice.projectId);
      return { ...line, item: line.itemId ? itemById.get(line.itemId) ?? null : null, expenseAccount: accountById.get(line.expenseAccountId) ?? null, taxCode: taxById.get(line.taxCodeId) ?? null, project: projectId ? projectById.get(projectId) ?? null : null, customFields: lineCustomFieldsMap.get(line.id) ?? {} };
    }),
    paidMinor,
    balanceMinor: header.invoice.documentStatus === "posted" ? Math.max(0, header.invoice.totalMinor - paidMinor) : 0,
    paymentStatus: paymentStatusOf({ documentStatus: header.invoice.documentStatus, totalMinor: header.invoice.totalMinor, settledMinor: paidMinor, ownNotesMinor: ownNotes.totalMinor, dueDate: header.invoice.dueDate }),
    /** The posted debit notes on the bill itself and what they took off its balance; empty when they cancel it. */
    lessNotes: cancelledBy.length ? null : ownNotes,
    payments: payments.map((row) => ({ id: row.id, paymentNumber: row.payment_number, date: row.date, reference: row.reference, allocatedMinor: row.allocated_minor, allocationId: row.allocation_id })),
    journal: journal ? { id: journal.id, entryNumber: journal.entry_number } : null,
    reversalJournal: reversalJournal ? { id: reversalJournal.id, entryNumber: reversalJournal.entry_number } : null,
    /** How often it was changed after posting. */
    edits: countEdits(context.sqlite, "purchase_invoice", invoiceId),
    order: order ? { id: order.id, orderNumber: order.order_number, status: order.status } : null,
    /** null when the bill has no goods. */
    goodsReceived,
    /** What the stock of its goods couldn't take of its price, booked as cost of sales (base currency). */
    stockDifferences: header.invoice.documentStatus === "posted" ? stockDifferenceNotes(context.sqlite, invoiceId) : [],
    linkedQuote: header.invoice.purchaseOrderId
      ? (context.sqlite.prepare(`SELECT pq.id, ${supplierPaperNameSql("pq", "quote_number")} AS quote_number, pq.document_status FROM purchase_quotes pq INNER JOIN purchase_orders po ON po.purchase_quote_id = pq.id WHERE po.id = ?`).get(header.invoice.purchaseOrderId) as { id: string; quote_number: string; document_status: string } | undefined)
      : undefined,
    sameAs: sameBill(context.sqlite, invoiceId),
    /** Why only its due date and wording can be edited, or null. */
    editLock: invoiceEditLock(context.sqlite, PURCHASE_FULFILMENT, header.invoice),
    goodsReceipts: listInvoiceDeliveries(context.sqlite, PURCHASE_FULFILMENT, invoiceId),
    /** Debit notes issued against the bill or applied to it, drafts and voided ones too. */
    debitNotes,
    /** The posted debit notes that cancel it in full, paid or not; empty when it still stands. */
    cancelledBy,
  };
}

/**
 * A bill can be linked to an issued or closed purchase order of the same
 * supplier and currency (closed: billed above the order, as in Manager). An
 * existing link is kept as it is; a draft, replaced or cancelled order is refused.
 */
function assertPurchaseOrderBillable(sqlite: any, orderId: string, bill: { supplierId: string; currencyCode: string; keptLinkOf: boolean }) {
  const order = sqlite.prepare("SELECT order_number, supplier_id, status, currency_code FROM purchase_orders WHERE id = ?").get(orderId) as { order_number: string; supplier_id: string; status: string; currency_code: string } | undefined;
  if (!order) throw new Error("Purchase order not found.");
  if (order.supplier_id !== bill.supplierId) throw new Error(`Purchase order ${order.order_number} belongs to another supplier.`);
  if (bill.keptLinkOf) return;
  if (order.status === "cancelled") throw new Error(`Purchase order ${order.order_number} is cancelled.`);
  if (order.status === "draft" || order.status === "pending_approval") throw new Error(`Purchase order ${order.order_number} is a draft: issue it before billing it.`);
  if (order.status === "superseded") throw new Error(`Purchase order ${order.order_number} was replaced by a newer revision.`);
  if (order.currency_code !== bill.currencyCode) throw new Error(`The purchase invoice must be in the order's currency (${order.currency_code}).`);
}

/** What a posted bill has, for its edit and its corrected copy: its supplier, accounts, tax codes, items and projects may be inactive since. */
function postedVersionOf(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string | null | undefined) {
  const lines = postedLinesOf(sqlite, "purchase_invoice_lines", invoiceId);
  const header = invoiceId ? (sqlite.prepare("SELECT supplier_id AS supplierId, project_id AS projectId FROM purchase_invoices WHERE id = ?").get(invoiceId) as { supplierId: string; projectId: string | null } | undefined) : undefined;
  return { lines, supplierId: header?.supplierId, projectIds: [header?.projectId, ...lines.map((line) => line.projectId)] };
}

type BillHeader = Pick<typeof purchaseInvoices.$inferSelect, "documentStatus" | "invoiceDate" | "supplierInvoiceDate">;

/**
 * The day the books take a bill on. What it was booked on stays while the date
 * on the paper does. `asks`: that date is closed, so a person has to agree to
 * the first open day before it is posted.
 */
function bookingOf(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], entered: ReturnType<typeof purchaseInvoiceInputSchema.parse>, current: BillHeader | undefined, intent: PurchaseInvoiceIntent): { data: typeof entered; supplierInvoiceDate: string | null; asks: LateBill | null } {
  const paper = entered.invoiceDate;
  const booked = (day: string) => ({ data: { ...entered, invoiceDate: day, taxDate: day }, supplierInvoiceDate: paper });
  const settled = current?.documentStatus === "posted" || current?.documentStatus === "pending_approval";
  if (settled && current.supplierInvoiceDate === paper) return { ...booked(current.invoiceDate), asks: null };
  // Another date typed on one that was booked later: that later day goes with the old one.
  const plain = { data: current?.supplierInvoiceDate ? { ...entered, taxDate: "" } : entered, supplierInvoiceDate: null, asks: null };
  if ((settled && current.invoiceDate === paper) || (!settled && intent === "draft")) return plain;
  const late = lateBill(sqlite, paper, entered.lines.map((line) => line.taxCodeId));
  return late ? { ...booked(late.day), asks: late } : plain;
}

export function savePurchaseInvoice(
  businessId: string,
  userId: string,
  input: PurchaseInvoiceInput,
  intent: PurchaseInvoiceIntent,
  invoiceId?: string,
  options?: { /** A person saves a form or posts it: what only that person can say is asked (`EditQuestionError`); `said` gets what became of the money on it. */ ask?: { answers: EditAnswers; said?: (text: string) => void }; bypassApprovalPolicy?: boolean; /** A draft posted as it was saved: nothing in `input` is new. */ asSaved?: boolean; /** A corrected copy: the bill it replaces. */ replacesInvoiceId?: string; /** A copy: what the bill `copiedFrom` uses stays usable. */ copiedFrom?: string },
) {
  if (options?.bypassApprovalPolicy || (options?.asSaved && invoiceId)) {
    assertMutationPermission(businessId, userId, "purchases", "post");
  } else {
    assertSavePermission(businessId, userId, "purchases", invoiceId, "draft");
  }
  const entered = purchaseInvoiceInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const currentHeader = invoiceId
    ? context.db.select().from(purchaseInvoices).where(eq(purchaseInvoices.id, invoiceId)).get()
    : undefined;
  const late = bookingOf(context.sqlite, entered, currentHeader, intent);
  const { data, supplierInvoiceDate } = late;
  if (intent !== "draft" || currentHeader?.documentStatus === "posted") assertHasLines(data.lines);
  const supplier = context.db.select().from(suppliers).where(eq(suppliers.id, data.supplierId)).get();
  // The posted bill itself, or for a corrected copy the one it replaces: what that uses may be inactive since.
  const posted = postedVersionOf(context.sqlite, currentHeader?.documentStatus === "posted" ? invoiceId : currentHeader ? currentHeader.replacesInvoiceId : options?.replacesInvoiceId);
  const kept = keptRecords(context.sqlite, [
    ["purchase_invoices", invoiceId], ["purchase_invoices", options?.copiedFrom ?? options?.replacesInvoiceId], ["purchase_orders", data.purchaseOrderId],
    ["purchase_proformas", data.purchaseProformaId], ["goods_receipts", data.goodsReceiptId],
  ]);
  if (!supplier || (!supplier.isActive && ![posted.supplierId, ...kept.partyIds].includes(supplier.id))) throw new Error("Choose an active supplier.");
  // Posted bills keep their VAT rounding method (D3); drafts and new bills use the current one.
  const calculationVersion = calculationVersionFor(currentHeader);
  const taxDate = data.taxDate || data.invoiceDate;
  const rateDay = supplierInvoiceDate ?? taxDate;
  const currentRateDay = currentHeader?.supplierInvoiceDate ?? currentHeader?.taxDate;
  const rateInput = {
    currencyCode: input.currencyCode ?? partyStartCurrency(context.sqlite, supplier.defaultCurrencyCode),
    follows: kept.currencyCodes,
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    // A bill booked later keeps the rate of its own date.
    relevantDate: rateDay,
    taxCodeIds: data.lines.map((line) => line.taxCodeId),
    enforceVatPolicy: true,
    draft: currentHeader?.documentStatus !== "posted" && intent === "draft",
  };
  const resolvedRate = currentHeader?.documentStatus === "posted"
    ? rateOfPostedEdit(context.sqlite, { ...currentHeader, taxDate: currentRateDay! }, rateInput, paidForPurchaseInvoice(context.sqlite, currentHeader.id) > 0)
    : resolveRateSnapshot(context.sqlite, rateInput);
  // Base-currency documents carry their tax date as the (meaningless) rate
  // date. Keep the posted snapshot so a posted document's date can be amended.
  const rate = currentHeader?.documentStatus === "posted" && resolvedRate.exchangeRateSource === "Base"
    && currentHeader.currencyCode === resolvedRate.currencyCode && currentHeader.exchangeRateSource === "Base"
    ? { ...resolvedRate, exchangeRateDate: currentHeader.exchangeRateDate }
    : resolvedRate;
  const rateMoves = currentHeader?.documentStatus === "posted" && rateDay !== currentRateDay && currentHeader.currencyCode === rate.currencyCode && currentHeader.exchangeRateSource !== "Base";
  if (currentHeader?.documentStatus === "posted" && !rateMoves && (
    currentHeader.currencyCode !== rate.currencyCode
    || currentHeader.exchangeRateToBase !== rate.exchangeRateToBase
    || currentHeader.exchangeRateDate !== rate.exchangeRateDate
    || currentHeader.exchangeRateSource !== rate.exchangeRateSource
  )) throw new Error(`The currency and exchange rate of a posted purchase invoice stay. Use ${REFUND_OR_CANCEL} for another one.`);
  validateProjectReferences(context.sqlite, { headerProjectId: data.projectId, lineProjectIds: data.lines.map((line) => line.projectId), keptProjectIds: [...posted.projectIds, ...kept.projectIds] });
  if (data.purchaseOrderId) assertPurchaseOrderBillable(context.sqlite, data.purchaseOrderId, { supplierId: data.supplierId, currencyCode: rate.currencyCode, keptLinkOf: currentHeader?.purchaseOrderId === data.purchaseOrderId });
  // The order is linked by its field only; a number typed in the reference never links.
  const effectivePurchaseOrderId = data.purchaseOrderId || ("purchaseOrderId" in input ? null : currentHeader?.purchaseOrderId) || null;
  const replacedId = currentHeader ? currentHeader.replacesInvoiceId : options?.replacesInvoiceId;
  // What is received already decides where an item goes, whether or not it is tracked by now.
  const itemAccounts = billItemAccounts(context.sqlite, data.lines, {
    billIds: [invoiceId, replacedId].filter((id) => id != null), receiptId: data.goodsReceiptId, orderId: effectivePurchaseOrderId, postedLines: posted.lines, posted: currentHeader?.documentStatus === "posted",
  });
  const postedLines = currentHeader?.documentStatus === "posted" ? posted.lines : onDueSide(context.sqlite, posted.lines, itemAccounts);
  const lines = calculateLines(context.sqlite, data.lines, rate.currencyMinorUnit, { accountTypeFilter: "expense", taxDirection: "purchases", supportItems: true, accountFieldOnLine: "expenseAccountId", amountsIncludeTax: data.amountsIncludeTax, documentDiscount: documentDiscountOf(data), calculationVersion, postedLines, itemAccounts });
  const amounts = totalsForLines(lines);
  const base = convertDocumentLinesToBase(lines, rate);
  const now = new Date().toISOString();
  const id = invoiceId ?? randomUUID();
  let recordedNumber = "";
  // An edit of a posted bill overwrites its journal entry and VAT rows with the
  // new version, unless nothing that drives the ledger has changed.
  const isPostedAmendment = currentHeader?.documentStatus === "posted";
  const previousLines = isPostedAmendment && invoiceId
    ? context.db.select().from(purchaseInvoiceLines).where(eq(purchaseInvoiceLines.purchaseInvoiceId, invoiceId)).orderBy(asc(purchaseInvoiceLines.position)).all()
    : [];
  const beforeSnapshot: DocumentSnapshot | null = isPostedAmendment && currentHeader
    ? {
        date: currentHeader.invoiceDate,
        taxDate: currentHeader.taxDate,
        partyId: currentHeader.supplierId,
        currencyCode: currentHeader.currencyCode,
        exchangeRateToBase: currentHeader.exchangeRateToBase,
        subtotalMinor: currentHeader.subtotalMinor,
        taxMinor: currentHeader.taxMinor,
        totalMinor: currentHeader.totalMinor,
        baseTotalMinor: currentHeader.baseTotalMinor,
        lines: previousLines.map((line) => ({
          description: line.description,
          descriptionRich: line.descriptionRich,
          quantityMicros: line.quantityMicros,
          unitPriceMinor: line.unitPriceMinor,
          accountId: line.expenseAccountId,
          taxCodeId: line.taxCodeId,
          netAmountMinor: line.netAmountMinor,
          taxAmountMinor: line.taxAmountMinor,
          grossAmountMinor: line.grossAmountMinor,
        })),
      }
    : null;
  const postingBefore = previousLines.map((line) => ({
    id: line.id,
    accountId: line.expenseAccountId,
    taxCodeId: line.taxCodeId,
    projectId: effectiveProjectId(line.projectId, currentHeader!.projectId),
    itemId: line.itemId,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
  }));
  const postingAfter = lines.map((line) => ({
    accountId: line.expenseAccountId,
    taxCodeId: line.taxCodeId,
    projectId: effectiveProjectId(line.projectId, data.projectId),
    itemId: line.itemId,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
  }));
  const postingChange = isPostedAmendment && currentHeader ? postingChangeBetween(
    { partyId: currentHeader.supplierId, date: currentHeader.invoiceDate, taxDate: currentHeader.taxDate, lines: postingBefore },
    { partyId: data.supplierId, date: data.invoiceDate, taxDate, lines: postingAfter },
  ) : "none";
  const postingChanged = postingChange !== "none";
  /** It is posted for the first time, or its figures change: then VAT and settlement follow. */
  const figuresPosted = !isPostedAmendment || postingChange === "figures";
  const periodHolds = isPostedAmendment && assertInvoiceEditable(context.sqlite, PURCHASE_FULFILMENT, currentHeader!, {
    posting: postingChange, before: previousLines, after: lines, orderChanged: (currentHeader!.purchaseOrderId ?? null) !== effectivePurchaseOrderId,
  });
  const partyChanged = Boolean(currentHeader && currentHeader.supplierId !== data.supplierId);
  if (options?.ask) {
    const { answers } = options.ask;
    const move = partyChanged && currentHeader?.documentStatus === "posted" && answers.move === undefined ? paymentsOnlyFor(context.sqlite, "supplier", currentHeader.id).map((entry) => entry.number) : [];
    const book = late.asks && answers.bookOn !== late.asks.day ? late.asks : null;
    if (move.length || book) throw new EditQuestionError({ move: move.length ? { numbers: move, to: supplier.name } : null, book });
  } else if (late.asks) throw new Error(`${late.asks.why} Open ${data.supplierInvoiceNumber || "it"} and post it there to book it on ${formatDate(late.asks.day)}.`);
  if (invoiceId && currentHeader) assertNotesStillFit(context.sqlite, PURCHASE_NOTES, invoiceId, { partyChanged, totalMinor: amounts.totalMinor, currencyCode: rate.currencyCode, minorUnit: rate.currencyMinorUnit });
  if (!figuresPosted) keepLineIds(lines, postingBefore, postingAfter);
  let amendment: ReturnType<typeof takeBackPosting> | null = null;
  let repostedEntryNumber: string | null = null;
  const approvalEval =
    currentHeader?.documentStatus === "posted" || intent === "draft" || options?.bypassApprovalPolicy
      ? { requiresApproval: false }
      : evaluateApprovalRequirement(businessId, userId, "purchase_invoice", base.baseTotalMinor, context.sqlite);
  // D6 (applied to bills as well): changing the total or VAT of a posted bill follows
  // the approval policy; a posted bill cannot return to "pending approval".
  if (
    currentHeader?.documentStatus === "posted"
    && !options?.bypassApprovalPolicy
    && (amounts.totalMinor !== currentHeader.totalMinor || amounts.taxMinor !== currentHeader.taxMinor)
    && evaluateApprovalRequirement(businessId, userId, "purchase_invoice", Math.max(base.baseTotalMinor, currentHeader.baseTotalMinor), context.sqlite).requiresApproval
  ) {
    throw new Error("This change alters the total or VAT of a posted purchase invoice and needs approval. Ask an approver to make it, or record a debit note.");
  }
  let finalStatus = "draft" as PurchaseInvoiceStatus;
  let copiedProforma: { id: string; number: string } | null = null;
  let billedReceipts: Delivery[] = [];
  let returnedReceipts: Delivery[] = [];
  let revaluations: ReceiptRevaluation[] = [];
  let room: RoomMade | null = null;
  runImmediateTransaction(context.sqlite, () => {
    if (!invoiceId && data.goodsReceiptId) assertCanBeInvoiced(context.sqlite, PURCHASE_FULFILMENT, data.goodsReceiptId);
    if (!invoiceId && data.known) assertKnowsJob(invoiceJob(context.sqlite, PURCHASE_FULFILMENT, purchaseInvoiceLinks(data)), data.known, purchaseInvoiceLinks(data));
    if (invoiceId) {
      assertUnchanged(context.sqlite, "purchase_invoices", invoiceId, data.version, "purchase invoice");
      keepVersion(context.sqlite, { type: "purchase_invoice", id: invoiceId, action: "edited", userId });
    }
    let internalNumber: string;
    let shouldPost = intent === "post" && !approvalEval.requiresApproval;
    let shouldSubmitApproval = !shouldPost && (intent === "submit_approval" || (intent === "post" && approvalEval.requiresApproval));
    let replace = false;
    let effectiveOrderId: string | null = null;
    let previousOrderId: string | null = null;
    let oldLineIds: string[] = [];
    let relinkDeliveries = () => {};
    let projectsBefore: ReturnType<typeof invoiceLineProjects> | null = null;
    if (invoiceId) {
      oldLineIds = (
        context.sqlite.prepare("SELECT id FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").all(invoiceId) as { id: string }[]
      ).map((r) => r.id);
      const current = currentHeader;
      if (!current) throw new Error("Purchase invoice not found.");
      if (current.documentStatus === "void") throw new Error("A cancelled purchase invoice cannot be edited.");
      if (current.documentStatus === "pending_approval" && !options?.bypassApprovalPolicy) {
        throw new Error("This purchase invoice is pending approval. Withdraw or reject it to draft before editing.");
      }
      if (postingChanged) {
        assertDateNotLocked(context.sqlite, current.invoiceDate, "Purchase invoice");
        if (figuresPosted) assertVatSourceUnlocked(context.sqlite, "purchase_invoice", invoiceId, current.taxDate);
      }
      if (isPostedAmendment && figuresPosted) {
        assertMutationPermission(businessId, userId, "purchases", "post");
        room = makeRoom(businessId, userId, context.sqlite, supplierPaymentConfig, { id: invoiceId, partyId: current.supplierId, currencyCode: current.currencyCode, totalMinor: current.totalMinor }, { totalMinor: amounts.totalMinor, partyChanged, move: Boolean(options?.ask?.answers.move) });
      }
      returnedReceipts = returnDeliveries(context.sqlite, PURCHASE_FULFILMENT, invoiceId, { partyId: data.supplierId, orderId: effectivePurchaseOrderId });
      assertDeliveriesKeepParty(context.sqlite, PURCHASE_FULFILMENT, invoiceId, data.supplierId);
      internalNumber = current.internalNumber;
      recordedNumber = internalNumber;
      if (current.documentStatus === "posted") {
        shouldPost = true;
        shouldSubmitApproval = false;
      }
      replace = current.documentStatus === "posted";
      assertSupplierInvoiceNumberAvailable(context.sqlite, data.supplierId, data.supplierInvoiceNumber, invoiceId);
      previousOrderId = current.purchaseOrderId ?? null;
      effectiveOrderId = effectivePurchaseOrderId;
      if (postingChanged) projectsBefore = invoiceLineProjects(context.sqlite, PURCHASE_NOTES, invoiceId);
      if (rateMoves) moveToRate(context.sqlite, "purchase_invoices", invoiceId, rate);
      context.sqlite.prepare(`
        UPDATE purchase_invoices SET supplier_id = ?, project_id = ?, supplier_invoice_number = ?,
          invoice_date = ?, tax_date = ?, due_date = ?, reference = ?, purchase_order_id = ?, subtotal_minor = ?,
          tax_minor = ?, total_minor = ?, currency_code = ?, exchange_rate_to_base = ?,
          exchange_rate_date = ?, exchange_rate_source = ?, base_subtotal_minor = ?,
          base_tax_minor = ?, base_total_minor = ?, updated_at = ?, notes = ?, terms = ? WHERE id = ?
      `).run(data.supplierId, data.projectId || null, data.supplierInvoiceNumber, data.invoiceDate, taxDate, data.dueDate, data.reference || null, effectivePurchaseOrderId, amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, base.baseSubtotalMinor, base.baseTaxMinor, base.baseTotalMinor, now, data.notes || null, data.terms || null, invoiceId);
      relinkDeliveries = holdDeliveryLines(context.sqlite, PURCHASE_FULFILMENT, invoiceId);
      context.sqlite.prepare("DELETE FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").run(invoiceId);
      context.sqlite.prepare("UPDATE purchase_invoices SET calculation_version = ? WHERE id = ?").run(calculationVersion, invoiceId);
    } else {
      // D1: the internal number is allocated at posting; drafts and bills awaiting approval carry a draft reference.
      assertDocumentCapacity(businessId, context.sqlite, "purchase_invoices");
      internalNumber = allocateDocumentNumber(context.sqlite, "purchaseInvoice", shouldPost);
      recordedNumber = internalNumber;
      assertSupplierInvoiceNumberAvailable(context.sqlite, data.supplierId, data.supplierInvoiceNumber);
      const resolvedOrderId = data.purchaseOrderId || null;
      effectiveOrderId = resolvedOrderId;
      context.sqlite.prepare(`
        INSERT INTO purchase_invoices (
          id, internal_number, supplier_id, project_id, supplier_invoice_number, invoice_date, tax_date,
          due_date, reference, purchase_order_id, document_status, subtotal_minor, tax_minor,
          total_minor, created_by, created_at, updated_at, posted_at, voided_at,
          currency_code, exchange_rate_to_base, exchange_rate_date,
          exchange_rate_source, base_subtotal_minor, base_tax_minor, base_total_minor, notes, terms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, internalNumber, data.supplierId, data.projectId || null, data.supplierInvoiceNumber, data.invoiceDate, taxDate, data.dueDate, data.reference || null, resolvedOrderId || null, amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, userId, now, now, rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, base.baseSubtotalMinor, base.baseTaxMinor, base.baseTotalMinor, data.notes || null, data.terms || null);
      if (!shouldPost) context.sqlite.prepare("UPDATE purchase_invoices SET draft_number = ? WHERE id = ?").run(internalNumber, id);
      if (options?.replacesInvoiceId) context.sqlite.prepare("UPDATE purchase_invoices SET replaces_invoice_id = ? WHERE id = ?").run(options.replacesInvoiceId, id);
      if (data.billScanId) linkBillScanInTransaction(context.sqlite, data.billScanId, id);
    }
    // The lines were priced with this flag, so it must be stored with them (it was not before v59).
    context.sqlite.prepare("UPDATE purchase_invoices SET amounts_include_tax = ?, subject = ?, supplier_invoice_date = ? WHERE id = ?").run(data.amountsIncludeTax ? 1 : 0, data.subject || null, supplierInvoiceDate, id);
    saveDocumentDiscountHeader(context.sqlite, "purchase_invoices", id, documentDiscountOf(data), lines, Boolean(data.amountsIncludeTax));
    saveDocumentSections(context.sqlite, "purchase_invoices", id, data);
    insertLines(context.db, id, lines);
    relinkDeliveries();
    moveDeliveriesToOrder(context.sqlite, PURCHASE_FULFILMENT, id, previousOrderId, effectiveOrderId);
    assertDeliveriesOfOrder(context.sqlite, PURCHASE_FULFILMENT, id);
    if (!invoiceId && data.goodsReceiptId) billedReceipts = [putOnInvoice(context.sqlite, PURCHASE_FULFILMENT, data.goodsReceiptId, { id, partyId: data.supplierId })];
    applyChosenLineUnits(context.sqlite, id, data.lines);
    saveLineCustomFieldValuesInTransaction(
      context.sqlite,
      "purchase_invoice_line",
      lines.map((l) => ({ lineId: l.id, customFields: l.customFields })),
      oldLineIds,
    );
    saveDocumentExtrasInTransaction(
      context.sqlite,
      { documentType: "purchase-invoice", documentId: id, customFieldEntity: "purchase_invoice", sources: [{ documentType: "purchase-order", documentId: data.purchaseOrderId }] },
      data,
    );
    if (shouldSubmitApproval) {
      context.sqlite.prepare("UPDATE purchase_invoices SET document_status = 'pending_approval' WHERE id = ?").run(id);
      recordPendingApprovalInTransaction(context.sqlite, {
        businessId,
        userId,
        entityType: "purchase_invoice",
        entityId: id,
        entityNumber: internalNumber,
        amountMinor: amounts.totalMinor,
        baseAmountMinor: base.baseTotalMinor,
        currencyCode: rate.currencyCode,
        targetIntent: "post",
      });
      finalStatus = "pending_approval";
    }
    if (shouldPost) assertMutationPermission(businessId, userId, "purchases", "post");
    if (shouldPost && !isPostedAmendment) rememberTypedRate(context.sqlite, businessId, userId, rate, rateInput);
    if (shouldPost && !replace) {
      internalNumber = assignFiscalNumberAtPosting(context.sqlite, "purchaseInvoice", id);
      recordedNumber = internalNumber;
    }
    if (shouldPost) {
      finalStatus = "posted";
      if (figuresPosted) {
        assertDateNotLocked(context.sqlite, data.invoiceDate, "Purchase invoice");
        assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
      }
      const postingLines = lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) }));
      let differences: BookedStockDifference[] = [];
      if (replace) differences = bookedStockDifferences(context.sqlite, id).filter((entry) => !isCoverDifference(entry));
      else {
        // The stock takes the bill's cost first: what it can't take is booked with the bill.
        context.sqlite.prepare("UPDATE purchase_invoices SET document_status = 'posted', posted_at = COALESCE(posted_at, ?) WHERE id = ?").run(now, id);
        revaluations = revalueReceiptsFromBill(context.sqlite, id);
        differences = stockDifferenceEntries(context.sqlite, id, revaluations.flatMap((entry) => entry.costs));
      }
      differences = [...differences, ...stockDifferenceEntries(context.sqlite, id, coverDifferences(context.sqlite, id, differences))];
      if (replace && postingChanged) {
        amendment = takeBackPosting(context.sqlite, {
          sourceType: "purchase_invoice",
          documentId: id,
          documentLabel: "Purchase Invoice",
          documentNumber: internalNumber,
        });
      }
      if (!replace || postingChanged) {
        repostedEntryNumber = postPurchaseInvoice(context.sqlite, { id, internalNumber, supplierId: data.supplierId, invoiceDate: data.invoiceDate, totalMinor: amounts.totalMinor, rate }, postingLines, differences).entryNumber;
      }
      if (figuresPosted) {
        replaceTaxEntries(context.sqlite, {
          sourceType: "purchase_invoice", sourceId: id, sourceNumber: internalNumber,
          partyName: supplier.name, taxDate, direction: "purchases", rate,
        }, postingLines);
      } else {
        // The same figures: the VAT rows are in the return as they are, and only follow to another project.
        if (postingChange === "coding") moveTaxEntriesToProjects(context.sqlite, "purchase_invoice", id, postingLines);
        if (!periodHolds) renameTaxEntryParty(context.sqlite, "purchase_invoice", id, supplier.name);
      }
      if (replace && figuresPosted) {
        assertNoteNotNeeded(context.sqlite, PURCHASE_NOTES, id);
        // A higher total is covered by what its own debit notes have left.
        coverWithSourceNotes(businessId, userId, context.sqlite, supplierPaymentConfig, [id]);
        // A lower one no longer needs all of what was closed without money.
        takeBackClosedRests(businessId, userId, context.sqlite, supplierPaymentConfig, id, { charges: true });
        const money = putBack(businessId, userId, context.sqlite, supplierPaymentConfig, room, { id, number: internalNumber, partyId: data.supplierId, currencyCode: rate.currencyCode, totalMinor: amounts.totalMinor });
        if (money) options?.ask?.said?.(money);
      }
      if (!replace && currentHeader) payCopyFromOriginal(businessId, userId, context.sqlite, "supplier", id);

      if (!invoiceId && data.applyAvailablePrepayment) {
        const availablePrepayments: SupplierUnallocatedPrepayment[] = getSupplierUnallocatedCredit(businessId, userId, data.supplierId)
          .filter((p: SupplierUnallocatedPrepayment) => p.currencyCode === rate.currencyCode && p.unallocatedAmountMinor > 0);

        if (availablePrepayments.length > 0) {
          let remainingBillMinor = amounts.totalMinor;

          if (data.applyPrepaymentPaymentId) {
            const target = availablePrepayments.find((p) => p.paymentId === data.applyPrepaymentPaymentId);
            if (target) {
              const maxApplicable = Math.min(remainingBillMinor, target.unallocatedAmountMinor);
              const customAmountMinor = data.applyPrepaymentAmount
                ? parseCurrencyAmountToMinor(data.applyPrepaymentAmount, rate.currencyMinorUnit)
                : maxApplicable;
              const allocMinor = Math.min(customAmountMinor, maxApplicable);
              if (allocMinor > 0) {
                applySettlementCredit(context.sqlite, supplierPaymentConfig, {
                  paymentId: target.paymentId,
                  documentId: id,
                  amount: allocMinor,
                });
              }
            }
          } else {
            // Auto-allocate FIFO
            for (const prepay of availablePrepayments) {
              if (remainingBillMinor <= 0) break;
              const allocMinor = Math.min(remainingBillMinor, prepay.unallocatedAmountMinor);
              if (allocMinor > 0) {
                applySettlementCredit(context.sqlite, supplierPaymentConfig, {
                  paymentId: prepay.paymentId,
                  documentId: id,
                  amount: allocMinor,
                });
                remainingBillMinor -= allocMinor;
              }
            }
          }
        }
      }
    }
    if (projectsBefore) moveNotesWithInvoice(context.sqlite, { businessId, userId }, PURCHASE_NOTES, id, projectsBefore);
    // The order closes once its posted bills cover it, and reopens when they no longer do (also the order it was moved from).
    syncPurchaseOrderBilling(context.sqlite, effectiveOrderId);
    if (previousOrderId && previousOrderId !== effectiveOrderId) syncPurchaseOrderBilling(context.sqlite, previousOrderId);
    // Copied from a supplier pro forma: it remembers this bill ("copied to", for reference only; it stays recorded and nothing posts from it).
    if (data.purchaseProformaId) {
      const proforma = context.sqlite.prepare("SELECT supplier_id, document_status, proforma_number FROM purchase_proformas WHERE id = ?").get(data.purchaseProformaId) as { supplier_id: string; document_status: string; proforma_number: string } | undefined;
      if (proforma && proforma.supplier_id === data.supplierId && proforma.document_status === "sent") {
        linkProformaToInvoice(context.sqlite, PURCHASE_PROFORMA_SIDE, data.purchaseProformaId, id);
        copiedProforma = { id: data.purchaseProformaId, number: proforma.proforma_number };
      }
    }
    // Last: the parts of one pro forma know each other once it is linked.
    if (shouldPost) settleStock(context.sqlite, { businessId, userId }, { billIds: [id], orderIds: [previousOrderId, effectiveOrderId], received: true, itemIds: [...previousLines, ...lines].map((line) => line.itemId) });
    if (shouldPost && (!replace || figuresPosted || previousOrderId !== effectiveOrderId)) settleDebitedGoods(context.sqlite, { businessId, userId }, { billIds: [id], orderIds: [previousOrderId, effectiveOrderId] });
    if (currentHeader) assertEditBillsOnce(context.sqlite, PURCHASE_FULFILMENT, id, data.known, { net: currentHeader.subtotalMinor, orderId: currentHeader.purchaseOrderId });
  });

  if (copiedProforma) {
    const { id: proformaId, number: proformaNumber } = copiedProforma;
    recordActivity(businessId, { userId, action: "updated", entityType: "purchase_proforma", entityId: proformaId, entityNumber: proformaNumber, summary: `Copied supplier pro forma ${proformaNumber} to a purchase invoice`, details: { purchaseInvoiceId: id }, sqlite: context.sqlite });
  }
  logDeliveries(businessId, userId, PURCHASE_FULFILMENT, billedReceipts, (receipt) => `Added ${receipt} to purchase invoice ${recordedNumber}`, { purchaseInvoiceId: id });
  logDeliveries(businessId, userId, PURCHASE_FULFILMENT, returnedReceipts, (receipt, returnedTo) => `Moved ${receipt} back to purchase invoice ${returnedTo}: its corrected copy ${recordedNumber} is for another supplier or order`);
  const formattedTotal = minorToCurrencyInput(amounts.totalMinor, rate.currencyMinorUnit);
  if (beforeSnapshot) {
    const change = describeAmendment(beforeSnapshot, {
      date: data.invoiceDate,
      taxDate,
      partyId: data.supplierId,
      currencyCode: rate.currencyCode,
      exchangeRateToBase: rate.exchangeRateToBase,
      subtotalMinor: amounts.subtotalMinor,
      taxMinor: amounts.taxMinor,
      totalMinor: amounts.totalMinor,
      baseTotalMinor: base.baseTotalMinor,
      lines: lines.map((line) => ({
        description: line.description,
        descriptionRich: storedFormattedDescription(line),
        quantityMicros: line.quantityMicros,
        unitPriceMinor: line.unitPriceMinor,
        accountId: line.expenseAccountId,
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
      entityType: "purchase_invoice",
      entityId: id,
      entityNumber: recordedNumber || data.supplierInvoiceNumber,
      summary: `Amended posted purchase invoice ${recordedNumber}: total ${beforeSnapshot.currencyCode} ${minorToDecimalString(beforeSnapshot.totalMinor, undefined, minorUnit)} → ${rate.currencyCode} ${minorToDecimalString(amounts.totalMinor, undefined, minorUnit)} (${change.lineChangeSummary})${journalNote}`,
      details: {
        supplierId: data.supplierId,
        totalMinor: amounts.totalMinor,
        currency: rate.currencyCode,
        supplierInvoiceNumber: data.supplierInvoiceNumber,
        status: "posted",
        amendment: amendmentResult
          ? { journalEntry: repostedEntryNumber }
          : null,
        ...change,
      },
    });
    return id;
  }
  const action = finalStatus === "posted" ? "posted" : !invoiceId ? "created" : "updated";
  recordActivity(businessId, {
    userId,
    action,
    entityType: "purchase_invoice",
    entityId: id,
    entityNumber: recordedNumber || data.supplierInvoiceNumber,
    summary: `${action === "posted" ? "Posted" : finalStatus === "pending_approval" ? "Submitted for approval" : action === "created" ? "Created draft" : "Updated"} purchase invoice ${recordedNumber || data.supplierInvoiceNumber} for ${rate.currencyCode} ${formattedTotal}${typedRateNote(rate)}${keptStockValueNote(revaluations, rate)}`,
    details: { supplierId: data.supplierId, totalMinor: amounts.totalMinor, currency: rate.currencyCode, supplierInvoiceNumber: data.supplierInvoiceNumber, status: finalStatus, ...(revaluations.length ? { stockValue: revaluations } : {}) },
  });

  return id;
}

/** Goods received before the bill that did not take its cost: which receipt, how much, why, and what of it went to cost of sales. */
function keptStockValueNote(revaluations: readonly ReceiptRevaluation[], rate: { baseCurrencyCode: string; baseMinorUnit: number }) {
  return revaluations.filter((entry) => entry.kept).map((entry) =>
    `; stock value of goods receipt ${entry.number} not changed${entry.keptMinor ? ` (difference ${rate.baseCurrencyCode} ${minorToDecimalString(entry.keptMinor, undefined, rate.baseMinorUnit)}${entry.costs.length ? ", booked as cost of sales" : ""})` : ""}: ${entry.kept}`).join("");
}

/** Neither the bill's own date nor its VAT date is in a closed period or VAT return. */
export const billDatesOpen = (sqlite: ReturnType<typeof getBusinessDb>["sqlite"], bill: { invoiceDate: string; taxDate: string }) =>
  !isDateLocked(sqlite, bill.invoiceDate) && !isVatDateLocked(sqlite, bill.taxDate);

export function duplicatePurchaseInvoice(
  businessId: string,
  userId: string,
  invoiceId: string,
  /** A corrected copy stands for the same bill: it keeps the supplier's number, and its dates (`keepDates`) while they are open. */
  options: { replacesInvoiceId?: string; purchaseOrderId?: string; keepDates?: boolean } = {},
) {
  assertMutationPermission(businessId, userId, "purchases", "create");
  const record = getPurchaseInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Purchase invoice not found.");
  // Reuse the already-fetched DB context rather than calling getBusinessDb a second time.
  const context = getBusinessDb(businessId, userId);
  const baseCurrency = getBaseCurrency(context.sqlite);
  const minorUnit = getCurrency(context.sqlite, record.invoice.currencyCode).minor_unit;
  const today = getBusinessTodayIso();
  const corrects = Boolean(options.replacesInvoiceId);
  const { keepDates = false } = options;
  const taxDate = keepDates ? record.invoice.taxDate : today;
  // The supplier still wants his money on the day his bill says; a plain duplicate goes by the supplier's terms.
  const dueDate = corrects
    ? (record.invoice.dueDate > today ? record.invoice.dueDate : today)
    : dueDateFor(today, record.supplier, getPaymentTermRules(businessId, userId, "purchases"));

  return savePurchaseInvoice(businessId, userId, {
    supplierId: record.invoice.supplierId,
    projectId: record.invoice.projectId ?? "",
    currencyCode: record.invoice.currencyCode,
    exchangeRateToBase: record.invoice.exchangeRateToBase,
    exchangeRateDate: record.invoice.currencyCode === baseCurrency.code ? today : record.invoice.exchangeRateDate,
    exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
    // With its dates it keeps its rate: the bill was posted with it on that day.
    ...(keepDates ? {} : correctedCopyRate(context.sqlite, record.invoice, taxDate, { replaces: corrects })),
    // Every other bill has a number of its own.
    supplierInvoiceNumber: corrects ? record.invoice.supplierInvoiceNumber : "",
    // A draft has the date on the paper; the books decide again when it is posted.
    invoiceDate: keepDates ? record.invoice.supplierInvoiceDate ?? record.invoice.invoiceDate : today,
    taxDate: keepDates && record.invoice.supplierInvoiceDate ? "" : taxDate,
    dueDate: keepDates ? record.invoice.dueDate : dueDate,
    // A plain copy keeps the reference and starts without the order (link it again if it is another part of it).
    reference: record.invoice.reference ?? "",
    purchaseOrderId: options.purchaseOrderId ?? "",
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
      discountValue: ((line as any).discountValue as any) || "0",
      expenseAccountId: line.expenseAccountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId ?? "",
      customFields: line.customFields ?? {},
      unitId: line.unitId ?? "",
    })),
  }, "draft", undefined, { replacesInvoiceId: options.replacesInvoiceId, copiedFrom: invoiceId });
}

export function deletePurchaseInvoice(businessId: string, userId: string, invoiceId: string) {
  assertDeleteDraftPermission(businessId, userId, "purchases", invoiceId);
  const context = getBusinessDb(businessId, userId);
  const invoice = context.db.select().from(purchaseInvoices).where(eq(purchaseInvoices.id, invoiceId)).get();
  if (!invoice) throw new Error("Purchase invoice not found.");
  if (invoice.documentStatus !== "draft") throw new Error("Only draft purchase invoices can be deleted.");
  let filesToRemove: string[] = [];
  let released: Delivery[] = [];
  context.sqlite.transaction(() => {
    // The draft's attachments and uploaded bill go with it.
    filesToRemove = detachDocumentAttachmentsInTransaction(context.sqlite, "purchase_invoice", invoiceId);
    // Supplier pro formas copied to this draft forget it (before the row goes: they point at it).
    unlinkProformasOfInvoice(context.sqlite, PURCHASE_PROFORMA_SIDE, invoiceId);
    // So do goods receipts: the goods stay received and can be billed again.
    released = releaseDeliveries(context.sqlite, PURCHASE_FULFILMENT, invoiceId, "deleted");
    returnChequesOfCopy(businessId, userId, context.sqlite, "purchase_invoice_id", { id: invoiceId, number: invoice.internalNumber, replacesId: invoice.replacesInvoiceId });
    context.db.delete(purchaseInvoices).where(eq(purchaseInvoices.id, invoiceId)).run();
    // The order reopens when what is left no longer covers it.
    syncPurchaseOrderBilling(context.sqlite, invoice.purchaseOrderId);
  }).immediate();
  removeStoredFiles(context.paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: "purchase_invoice",
    entityId: invoiceId,
    entityNumber: invoice.internalNumber,
    summary: `Deleted draft purchase invoice ${invoice.internalNumber}`,
  });
  logDeliveries(businessId, userId, PURCHASE_FULFILMENT, released, (receipt, returnedTo) => (returnedTo ? `Moved ${receipt} back to purchase invoice ${returnedTo} from its deleted corrected copy ${invoice.internalNumber}` : `Took ${receipt} off deleted draft purchase invoice ${invoice.internalNumber}`));
}

/**
 * Voids a posted bill: its journal entry and VAT leave the month and return
 * they stand in, which must be open. `keepDeliveries`: a corrected copy takes
 * the goods receipts over.
 */
export function voidPurchaseInvoice(businessId: string, userId: string, invoiceId: string, options: { reason?: string; keepDeliveries?: boolean; /** When it leaves the books (void-day-service.ts); on its own day by itself, which must be open. */ day?: string } = {}) {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  const context = getBusinessDb(businessId, userId);
  const invoice = context.db.select().from(purchaseInvoices).where(eq(purchaseInvoices.id, invoiceId)).get();
  if (!invoice) throw new Error("Purchase invoice not found.");
  if (invoice.documentStatus !== "posted") throw new Error("Only posted purchase invoices can be cancelled.");
  const noteBlock = noteVoidBlock(context.sqlite, PURCHASE_NOTES, invoice);
  if (noteBlock) throw new Error(noteBlock);
  if (paidForPurchaseInvoice(context.sqlite, invoiceId) > 0) throw new Error(`Payments or credit are applied to it. Use ${REFUND_OR_CANCEL} on ${invoice.internalNumber}.`);
  const deliveryBlock = deliveryVoidBlock(context.sqlite, PURCHASE_FULFILMENT, invoiceId);
  if (deliveryBlock) throw new Error(deliveryBlock.message);
  const now = new Date().toISOString();
  let released: Delivery[] = [];
  let takenOut = "";
  context.sqlite.transaction(() => {
    const source = { type: "purchase_invoice", id: invoiceId, date: invoice.invoiceDate, taxDate: invoice.taxDate };
    const day = chosenVoidDay(context.sqlite, source, laterOf(options.day, earliestInvoiceVoid(context.sqlite, "purchases", source)));
    keepVersion(context.sqlite, { type: "purchase_invoice", id: invoiceId, action: "voided", reason: options.reason });
    takeOutOfBooks(context.sqlite, source, day);
    takenOut = onDayText(day);
    context.sqlite.prepare("UPDATE purchase_invoices SET document_status = 'void', voided_at = ?, void_reason = ?, updated_at = ? WHERE id = ?").run(now, options.reason?.trim() || null, now, invoiceId);
    // What was received stays received and can be billed again.
    if (!options.keepDeliveries) released = releaseDeliveries(context.sqlite, PURCHASE_FULFILMENT, invoiceId, "voided");
    settleStock(context.sqlite, { businessId, userId }, { billIds: [invoiceId], orderIds: [invoice.purchaseOrderId], received: true, itemIds: context.sqlite.prepare("SELECT DISTINCT item_id FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").pluck().all(invoiceId) as (string | null)[] });
    settleDebitedGoods(context.sqlite, { businessId, userId }, { orderIds: [invoice.purchaseOrderId] });
    // The order reopens when what is left no longer covers it.
    syncPurchaseOrderBilling(context.sqlite, invoice.purchaseOrderId);
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "voided",
    entityType: "purchase_invoice",
    entityId: invoiceId,
    entityNumber: invoice.internalNumber,
    summary: `Cancelled purchase invoice ${invoice.internalNumber}${takenOut}${options.reason?.trim() ? ` (${options.reason.trim()})` : ""}`,
    details: { supplierId: invoice.supplierId, supplierInvoiceNumber: invoice.supplierInvoiceNumber },
  });
  logDeliveries(businessId, userId, PURCHASE_FULFILMENT, released, (receipt, returnedTo) => (returnedTo ? `Moved ${receipt} back to purchase invoice ${returnedTo} from its cancelled corrected copy ${invoice.internalNumber}` : `Took ${receipt} off cancelled purchase invoice ${invoice.internalNumber}`));
}

function buildPurchaseInvoiceInputFromRecord(
  context: ReturnType<typeof getBusinessDb>,
  record: NonNullable<ReturnType<typeof getPurchaseInvoice>>,
): PurchaseInvoiceInput {
  const minorUnit = getCurrency(context.sqlite, record.invoice.currencyCode).minor_unit;
  return {
    supplierId: record.invoice.supplierId,
    projectId: record.invoice.projectId ?? "",
    currencyCode: record.invoice.currencyCode,
    exchangeRateToBase: record.invoice.exchangeRateToBase,
    exchangeRateDate: record.invoice.exchangeRateDate,
    exchangeRateSource: record.invoice.exchangeRateSource as any,
    supplierInvoiceNumber: record.invoice.supplierInvoiceNumber,
    invoiceDate: record.invoice.supplierInvoiceDate ?? record.invoice.invoiceDate,
    taxDate: record.invoice.supplierInvoiceDate ? "" : record.invoice.taxDate,
    dueDate: record.invoice.dueDate,
    reference: record.invoice.reference ?? "",
    notes: record.invoice.notes ?? "",
    terms: record.invoice.terms ?? "",
    purchaseOrderId: record.invoice.purchaseOrderId ?? "",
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
      expenseAccountId: line.expenseAccountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId ?? "",
      customFields: line.customFields ?? {},
      unitId: line.unitId ?? "",
    })),
  };
}

export function postPurchaseInvoiceDoc(
  businessId: string,
  userId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
  /** A person posts it: a closed month is asked about (`EditQuestionError`). */
  ask?: { answers: EditAnswers },
): PurchaseInvoiceStatus {
  const context = getBusinessDb(businessId, userId);
  const record = getPurchaseInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Purchase invoice not found.");
  const forApproval = intent === "submit_approval" || evaluateApprovalRequirement(businessId, userId, "purchase_invoice", record.invoice.baseTotalMinor, context.sqlite).requiresApproval;
  assertPostDraftPermission(businessId, userId, "purchases", forApproval);
  if (record.invoice.documentStatus === "posted") return "posted";
  if (record.invoice.documentStatus === "void") throw new Error("A cancelled purchase invoice cannot be posted.");
  if (record.invoice.documentStatus === "pending_approval") {
    throw new Error("This purchase invoice is pending approval and must be finalized through the approval queue.");
  }

  savePurchaseInvoice(businessId, userId, buildPurchaseInvoiceInputFromRecord(context, record), forApproval ? "submit_approval" : "post", invoiceId, { asSaved: !forApproval, ask });
  return forApproval ? "pending_approval" : "posted";
}

export function postPendingPurchaseInvoice(businessId: string, userId: string, invoiceId: string) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const record = getPurchaseInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Purchase invoice not found.");
  if (record.invoice.documentStatus === "posted") return;
  if (record.invoice.documentStatus === "void") throw new Error("A cancelled purchase invoice cannot be posted.");
  const context = getBusinessDb(businessId, userId);
  savePurchaseInvoice(
    businessId,
    userId,
    buildPurchaseInvoiceInputFromRecord(context, record),
    "post",
    invoiceId,
    { bypassApprovalPolicy: true },
  );
}

export function revertPurchaseInvoiceToDraft(businessId: string, userId: string, invoiceId: string) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite
    .prepare("SELECT id, document_status FROM purchase_invoices WHERE id = ?")
    .get(invoiceId) as { id: string; document_status: string } | undefined;
  if (!row) throw new Error("Purchase invoice not found.");
  if (row.document_status !== "pending_approval") {
    throw new Error(`Cannot return purchase invoice in "${row.document_status}" status to draft.`);
  }
  context.sqlite
    .prepare("UPDATE purchase_invoices SET document_status = 'draft', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), invoiceId);
}

export type BatchPurchaseActionResult = {
  successCount: number;
  postedCount?: number;
  pendingApprovalCount?: number;
  failedCount: number;
  errors: { id: string; number?: string; error: string }[];
};

export function batchPostPurchaseInvoices(
  businessId: string,
  userId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): BatchPurchaseActionResult {
  const access = getBusinessAccess(businessId, userId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");
  assertPostDraftPermission(businessId, userId, "purchases", intent === "submit_approval" || access.requiresApproval);
  const result: BatchPurchaseActionResult = {
    successCount: 0,
    postedCount: 0,
    pendingApprovalCount: 0,
    failedCount: 0,
    errors: [],
  };
  for (const id of invoiceIds) {
    let billNumber: string | undefined;
    try {
      const record = getPurchaseInvoice(businessId, userId, id);
      if (!record) {
        result.failedCount++;
        result.errors.push({ id, error: "Purchase invoice not found" });
        continue;
      }
      billNumber = record.invoice.internalNumber;
      if (record.invoice.documentStatus === "posted") {
        result.successCount++;
        result.postedCount = (result.postedCount ?? 0) + 1;
        continue;
      }
      if (record.invoice.documentStatus === "void") {
        result.failedCount++;
        result.errors.push({ id, number: billNumber, error: "A cancelled purchase invoice cannot be posted" });
        continue;
      }
      const nextStatus = postPurchaseInvoiceDoc(businessId, userId, id, intent);
      result.successCount++;
      if (nextStatus === "pending_approval") {
        result.pendingApprovalCount = (result.pendingApprovalCount ?? 0) + 1;
      } else {
        result.postedCount = (result.postedCount ?? 0) + 1;
      }
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, number: billNumber, error: err instanceof Error ? err.message : "Posting failed" });
    }
  }
  return result;
}

export function batchVoidPurchaseInvoices(businessId: string, userId: string, invoiceIds: string[]): BatchPurchaseActionResult {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  const result: BatchPurchaseActionResult = { successCount: 0, failedCount: 0, errors: [] };
  for (const id of invoiceIds) {
    try {
      const record = getPurchaseInvoice(businessId, userId, id);
      if (!record) {
        result.failedCount++;
        result.errors.push({ id, error: "Purchase invoice not found" });
        continue;
      }
      if (record.invoice.documentStatus === "void") {
        result.successCount++;
        continue;
      }
      if (record.invoice.documentStatus !== "posted") {
        // Voiding never deletes: drafts and bills awaiting approval are removed only by an explicit Delete.
        result.failedCount++;
        result.errors.push({ id, number: record.invoice.internalNumber, error: "Only posted purchase invoices can be cancelled. Delete drafts instead." });
        continue;
      }
      voidPurchaseInvoice(businessId, userId, id);
      result.successCount++;
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, number: (getPurchaseInvoice(businessId, userId, id)?.invoice.internalNumber) || id, error: err instanceof Error ? err.message : "Cancel failed" });
    }
  }
  return result;
}

export function batchDeletePurchaseInvoices(businessId: string, userId: string, invoiceIds: string[]): BatchPurchaseActionResult {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  const result: BatchPurchaseActionResult = { successCount: 0, failedCount: 0, errors: [] };
  for (const id of invoiceIds) {
    try {
      deletePurchaseInvoice(businessId, userId, id);
      result.successCount++;
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, error: err instanceof Error ? err.message : "Delete failed" });
    }
  }
  return result;
}

export type PayablesDueSummary = {
  openCount: number;
  openBaseMinor: number;
  dueCount: number;
  dueBaseMinor: number;
  overdueCount: number;
  overdueBaseMinor: number;
};

/**
 * What is owed on posted bills, and of that what is due on or before `today + horizonDays` (overdue included),
 * in base currency. Foreign bills are converted pro rata from their base total.
 */
export function getPayablesDueSummary(businessId: string, userId: string, today: string, horizonDays = 7): PayablesDueSummary {
  const { sqlite } = getBusinessDb(businessId, userId);
  const horizon = addDaysIso(today, horizonDays);
  return sqlite.prepare(`
    WITH ${PURCHASE_SETTLEMENT_CTE},
    open_bills AS (
      SELECT pi.due_date,
        pi.total_minor - (${PURCHASE_PAID_FOREIGN_EXPR}) AS foreign_open,
        CASE WHEN pi.total_minor > 0
          THEN CAST(ROUND(pi.base_total_minor * (pi.total_minor - (${PURCHASE_PAID_FOREIGN_EXPR})) * 1.0 / pi.total_minor) AS INTEGER)
          ELSE 0 END AS base_open
      FROM purchase_invoices pi
      LEFT JOIN payment_alloc pa ON pa.invoice_id = pi.id
      LEFT JOIN debit_alloc da ON da.invoice_id = pi.id
      WHERE pi.document_status = 'posted'
    )
    SELECT
      COUNT(*) AS openCount,
      COALESCE(SUM(base_open), 0) AS openBaseMinor,
      COALESCE(SUM(CASE WHEN due_date <= @horizon THEN 1 ELSE 0 END), 0) AS dueCount,
      COALESCE(SUM(CASE WHEN due_date <= @horizon THEN base_open ELSE 0 END), 0) AS dueBaseMinor,
      COALESCE(SUM(CASE WHEN due_date < @today THEN 1 ELSE 0 END), 0) AS overdueCount,
      COALESCE(SUM(CASE WHEN due_date < @today THEN base_open ELSE 0 END), 0) AS overdueBaseMinor
    FROM open_bills WHERE foreign_open > 0
  `).get({ today, horizon }) as PayablesDueSummary;
}

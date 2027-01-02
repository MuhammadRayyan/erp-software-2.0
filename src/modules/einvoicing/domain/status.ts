/**
 * E-invoice statuses and the rules built on them, each written once
 * (flow finding F5): the service derives its SQL from these lists, the guard
 * and the lists use the same functions.
 */
export const EINVOICE_STATUSES = ["NotApplicable", "NeedsData", "Ready", "Queued", "Submitting", "Submitted", "Accepted", "Rejected", "Failed", "Held"] as const;
export type EInvoiceStatus = (typeof EINVOICE_STATUSES)[number];

/**
 * Why a document has no e-invoice (einvoice_documents.not_applicable_code, v88).
 * `unsupported` is the odd one: the document does need an e-invoice, but this
 * app cannot make it, so it is shown as "Can't be made here" and needs attention.
 */
export const NOT_APPLICABLE_CODES = ["consumer", "individual", "before_start", "voided", "off", "excluded", "unsupported"] as const;
export type NotApplicableCode = (typeof NOT_APPLICABLE_CODES)[number];

/**
 * What badges, lists and filters show: the stored status, with `unsupported`
 * split off "Not needed", and a refused invoice that credit notes cancelled in
 * full split off "Rejected": it is done with (`cancelled`, see statusSql).
 */
export type EInvoiceDisplayStatus = EInvoiceStatus | "Unsupported" | "Cancelled";

export function isUnsupported(status: string | null | undefined, notApplicableCode: string | null | undefined) {
  return status === "NotApplicable" && notApplicableCode === "unsupported";
}

export function displayStatus(status: EInvoiceDisplayStatus, notApplicableCode?: string | null, cancelled?: boolean): EInvoiceDisplayStatus {
  if (status === "Rejected" && cancelled) return "Cancelled";
  return isUnsupported(status, notApplicableCode) ? "Unsupported" : status;
}

/** Only this environment reaches customers and the FTA; everything else is practice, which has no deadlines. */
const REAL_ENVIRONMENT = "production";
export const isPractice = (environment: string | null | undefined) => environment !== REAL_ENVIRONMENT;

/** What needs work first: the order of the register, and of a sort by status (by meaning, not by the stored name). */
const WORK_ORDER: readonly EInvoiceDisplayStatus[] = ["Failed", "Rejected", "NeedsData", "Unsupported", "Held", "Ready", "Queued", "Submitting", "Submitted", "Accepted", "Cancelled", "NotApplicable"];

/** The same rule as shownWhileOff (statusSql), for one e-invoice. */
export const shownWhileOff = (doc: { status: EInvoiceStatus; environment: string }) => !isPractice(doc.environment) || doc.status === "Held";

/** Not finished yet: everything but "not needed" and "delivered". */
export const OPEN_STATUSES: readonly EInvoiceStatus[] = ["NeedsData", "Ready", "Queued", "Submitting", "Submitted", "Rejected", "Failed", "Held"];
/** The user has to act, whatever the deadline. */
const ATTENTION_STATUSES: readonly EInvoiceStatus[] = ["NeedsData", "Rejected", "Held"];
/** On its way (a failure counts while an automatic retry is pending). */
const IN_PROGRESS_STATUSES: readonly EInvoiceStatus[] = ["Queued", "Submitting", "Submitted"];
/** Lock the source document against fiscal changes (a rejection depends on its stage, see locksSource). */
const LOCKING_STATUSES: readonly EInvoiceStatus[] = ["Queued", "Submitting", "Submitted", "Accepted", "Failed", "Held"];
/** Nothing was sent: the snapshot may be rebuilt from the source. */
const REBUILDABLE_STATUSES: readonly EInvoiceStatus[] = ["NotApplicable", "NeedsData", "Ready"];

type StatusFacts = {
  status: EInvoiceStatus | EInvoiceDisplayStatus;
  notApplicableCode?: string | null;
  nextAttemptAt?: string | null;
  rejectionStage?: string | null;
};

const stored = (status: StatusFacts["status"]): EInvoiceStatus => (status === "Unsupported" ? "NotApplicable" : status === "Cancelled" ? "Rejected" : status);
/** Still something to do or to wait for. */
const isOpen = (status: StatusFacts["status"]) => status !== "Cancelled" && OPEN_STATUSES.includes(stored(status));

/** `status` as shown (displayStatus). */
export function isOverdue(doc: { status: StatusFacts["status"]; reportDueDate?: string | null; environment: string }, today: string) {
  return Boolean(!isPractice(doc.environment) && doc.reportDueDate && isOpen(doc.status) && doc.reportDueDate < today);
}

/**
 * The user has to act: missing details, refused, on hold, retries used up,
 * past the reporting deadline, or a document this app cannot e-invoice.
 */
export function needsAttention(doc: StatusFacts & { overdue?: boolean }) {
  if (doc.status === "Unsupported" || isUnsupported(doc.status, doc.notApplicableCode)) return true;
  if (doc.status === "Cancelled") return false;
  if (doc.status === "Failed" && !doc.nextAttemptAt) return true;
  if (ATTENTION_STATUSES.includes(stored(doc.status))) return true;
  return Boolean(doc.overdue) && isOpen(doc.status);
}

export function isInProgress(doc: StatusFacts) {
  return IN_PROGRESS_STATUSES.includes(stored(doc.status)) || (doc.status === "Failed" && Boolean(doc.nextAttemptAt));
}

/** True while the snapshot may still be rebuilt: nothing was sent, or the provider refused it before transmission. */
export function isRebuildableStatus(doc: Pick<StatusFacts, "status" | "rejectionStage">) {
  return REBUILDABLE_STATUSES.includes(stored(doc.status)) || (doc.status === "Rejected" && doc.rejectionStage === "provider");
}

/**
 * Whether the e-invoice locks its source document against fiscal changes. A
 * rejection locks unless the provider refused it before transmission; when its
 * stage is not given (lists know the status only) it is left to the server.
 */
export function locksSource(doc: Pick<StatusFacts, "status" | "rejectionStage">): boolean {
  if (doc.status === "Rejected") return doc.rejectionStage !== undefined && doc.rejectionStage !== "provider";
  return LOCKING_STATUSES.includes(stored(doc.status));
}

const sqlList = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");

/** The same rules as SQL conditions on einvoice_documents (`alias`), for counts and filters. */
export function statusSql(alias: string) {
  const d = alias ? `${alias}.` : "";
  /** A refused invoice that posted credit notes cancel in full (notesCancelling says the same of one invoice). */
  const cancelled = `(${d}status = 'Rejected' AND ${d}source_type = 'sales_invoice' AND EXISTS (SELECT 1 FROM sales_invoices si WHERE si.id = ${d}source_id AND si.total_minor > 0
    AND si.total_minor <= (SELECT COALESCE(SUM(cn.total_minor), 0) FROM sales_credit_notes cn WHERE cn.source_invoice_id = si.id AND cn.document_status = 'posted')))`;
  const open = `(${d}status IN (${sqlList(OPEN_STATUSES)}) AND NOT ${cancelled})`;
  const overdue = (todayParam: string) => `(${open} AND ${d}environment = '${REAL_ENVIRONMENT}' AND ${d}report_due_date < ${todayParam})`;
  const unsupported = `(${d}status = 'NotApplicable' AND ${d}not_applicable_code = 'unsupported')`;
  /** A number per status in WORK_ORDER. */
  const workOrder = `CASE WHEN ${unsupported} THEN ${WORK_ORDER.indexOf("Unsupported")} WHEN ${cancelled} THEN ${WORK_ORDER.indexOf("Cancelled")} ${WORK_ORDER.filter((status) => status !== "Unsupported" && status !== "Cancelled").map((status) => `WHEN ${d}status = '${status}' THEN ${WORK_ORDER.indexOf(status)}`).join(" ")} ELSE ${WORK_ORDER.length} END`;
  return {
    open: `(${open} OR ${unsupported})`,
    unsupported,
    cancelled,
    /** Sent or to be sent to a provider, not practice. */
    real: `${d}environment = '${REAL_ENVIRONMENT}'`,
    /** What stays to be seen while e-invoicing is off: a provider has it, or it still holds its document. */
    shownWhileOff: `(${d}environment = '${REAL_ENVIRONMENT}' OR ${d}status = 'Held')`,
    /** Not needed: every NotApplicable document except the unsupported ones. */
    notNeeded: `(${d}status = 'NotApplicable' AND ${d}not_applicable_code IS NOT 'unsupported')`,
    /** Bind the business date to `todayParam` (a named or positional placeholder). */
    overdue,
    attention: (todayParam: string) =>
      `((${d}status IN (${sqlList(ATTENTION_STATUSES)}) AND NOT ${cancelled}) OR (${d}status = 'Failed' AND ${d}next_attempt_at IS NULL) OR ${overdue(todayParam)} OR ${unsupported})`,
    inProgress: `(${d}status IN (${sqlList(IN_PROGRESS_STATUSES)}) OR (${d}status = 'Failed' AND ${d}next_attempt_at IS NOT NULL))`,
    workOrder,
    /** The same, with everything after "ready to send" as one group (the register's default order). */
    workFirst: `MIN(${WORK_ORDER.indexOf("Ready") + 1}, ${workOrder})`,
  };
}

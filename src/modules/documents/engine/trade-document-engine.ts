import { assertUnchanged } from "@/modules/shared/record-version";
import { markDocumentImagesUsed } from "@/modules/document-images/document-image-service";
import { storedFormattedDescription } from "@/modules/documents/line-description";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { documentSectionColumns } from "@/modules/document-sections/sections";
import { addDaysIso } from "@/core/dates";
import { assignLineUnitsSql, type LineTable } from "@/modules/units-of-measure/line-units";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { z } from "zod";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertPostDraftPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import type { ModuleKey } from "@/core/permissions/permissions";
import { createDocumentRevision, deleteDraftRevision, type RevisionEngineConfig } from "@/core/versioning/revision-engine";
import { allocateDocumentNumber, assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { calculateLines, documentDiscountHeaderValues, documentDiscountLineColumns, documentDiscountOf, totalsForLines, type StoredLine } from "@/modules/accounting/services/document-line-calculator";
import { evaluateApprovalRequirement, recordPendingApprovalInTransaction } from "@/modules/approvals/approval-policy";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import { typedRateNote } from "@/modules/currency/rates";
import { resolveRateSnapshot } from "@/modules/currency/validation";
import { saveLineCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { saveDocumentExtrasInTransaction } from "@/modules/documents/document-extras";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import type { CustomFieldEntityType } from "@/modules/custom-fields/custom-field-input";
import { keptRecords, type KeptFrom } from "./kept-records";
import { validateProjectReferences } from "@/modules/projects/project-validation";
import { assertQuoteLinkable, type DocumentReference, findDocumentByReference, UNLINKABLE_QUOTE_STATUSES, insertLineRows, insertRow, updateRow, type ColumnValues } from "./document-sql";

/**
 * Config-driven engine for priced, revisable trade documents: sales quotes,
 * sales orders, purchase quotes and purchase orders.
 *
 * The engine owns the shared lifecycle — draft create/update, line
 * calculation, numbering, status transitions, source-quote linking, revision
 * and draft deletion, activity logging. Each document supplies a
 * {@link TradeDocumentConfig}: its tables/columns, status vocabulary, messages
 * and a few hooks for document-specific rules.
 *
 * Every exported command asserts its own permission against `config.module`
 * (create/edit on save, approve to issue, edit to close, delete to cancel or
 * delete, create to revise), plus the in-flight `approve` check when a save
 * leaves the document issued. Document services delegate to these commands;
 * `npm run check:permissions` verifies the delegation.
 */

type Sqlite = Database.Database;
type Row = Record<string, unknown>;
type Data = Record<string, unknown> & {
  projectId: string;
  amountsIncludeTax: boolean;
  documentDiscountType?: string;
  documentDiscountValue?: string;
  contentSections?: unknown;
  termsSections?: unknown;
  date: string;
  reference: string;
  notes: string;
  terms: string;
  currencyCode?: string;
  exchangeRateToBase?: string;
  exchangeRateDate?: string;
  exchangeRateSource?: string;
  lines: { projectId: string }[];
  customFields?: Record<string, string>;
};

export type TradeSaveIntent = "draft" | "issue" | "submit_approval";
export type TradeSaveOptions = { bypassApprovalPolicy?: boolean };

export type TradeDocumentConfig = {
  entityType: "sales_quote" | "sales_order" | "purchase_quote" | "purchase_order" | "sales_proforma" | "purchase_proforma";
  /** Lower-case document name used in messages, e.g. "sales quote". */
  label: string;
  module: Extract<ModuleKey, "sales" | "purchases">;
  /** Number series: drafts carry a reference from its draft series; the number is assigned when issued. */
  numbering: "salesQuote" | "salesOrder" | "purchaseQuote" | "purchaseOrder" | "salesProforma" | "purchaseProforma";
  schema: z.ZodType<Data, unknown>;
  table: string;
  numberColumn: string;
  statusColumn: "document_status" | "status";
  dateColumn: string;
  /** Column holding the expiry/expected date, the input field feeding it, and how an empty value is stored. */
  expected: { column: string; field: string; empty: "" | null };
  /** Key used for the document number in activity details ("quoteNumber" / "orderNumber"). */
  numberDetailKey: string;
  party: {
    table: "customers" | "suppliers";
    column: "customer_id" | "supplier_id";
    field: "customerId" | "supplierId";
    inactiveMessage: string;
  };
  lines: {
    table: string;
    parentColumn: string;
    calculation: { accountTypeFilter: "income" | "expense"; taxDirection: "sales" | "purchases" };
    customFieldEntity: CustomFieldEntityType;
  };
  statuses: { open: string; closed: string };
  messages: {
    notEditable: string;
    /** Statuses that block editing with `notEditable`. */
    lockedStatuses: readonly string[];
    issueOnlyDraft: string;
    closeOnlyOpen: string;
    cancelClosed: string;
  };
  activity: {
    /** Verb for an issuing save, e.g. "Issued" / "Confirmed". */
    saveIssueVerb: string;
    /** Summary verb for {@link issueTradeDocument}, e.g. "Issued". */
    issueVerb: string;
    /** Summary verb for close, e.g. "Accepted" / "Completed". */
    closeVerb: string;
    /** Suffix for revision summaries: "Created revision N (X) from <revisionSource>". */
    revisionSource: string;
    revisionSourceIdKey: "sourceQuoteId" | "sourceOrderId";
  };
  revision: RevisionEngineConfig;
  /** Revision columns written when a document is created (quotes start their own revision family). */
  newRevisionFamily?: boolean;
  /** Extra header columns saved from the parsed input (e.g. a quote's custom and terms sections). */
  extraHeader?: (data: Data) => Record<string, string | number | null>;
  /** Timestamp columns stamped on status transitions (purchase orders). */
  timestamps?: { issued: string; closed: string; cancelled: string };
  /** Maker-checker approval policy (purchase orders). */
  approval?: { entityType: "purchase_order"; pendingStatus: string };
  /** Upstream quote an order converts from. */
  source?: {
    table: "sales_quotes" | "purchase_quotes";
    column: "sales_quote_id" | "purchase_quote_id";
    field: "salesQuoteId" | "purchaseQuoteId";
    invalidParentMessage: string;
    /** Link the quote from a number typed in the reference (default). False when the reference is the customer's own number. */
    linkFromReference?: boolean;
    /** One quote can lead to several documents (sales: separate LPOs per phase or site). Default: one. */
    allowSeveral?: boolean;
    /** Something else that keeps the quote accepted when no order uses it (sales: a live invoice made straight from it). */
    keptBy?: (sqlite: Sqlite, sourceId: string) => unknown;
  };
  /** A closed (completed) document can be edited; it keeps its status and `afterSave` decides it again. */
  editClosed?: boolean;
  /** Runs in the save transaction after the lines are written (sales orders: recheck the invoicing status). */
  afterSave?: (sqlite: Sqlite, documentId: string) => void;
  /**
   * Documents that point at this document's lines (purchase orders: goods
   * receipt lines). Lines are rewritten on every save, so the links are
   * detached before and reattached to the new lines after.
   */
  lineLinks?: { detach: (sqlite: Sqlite, documentId: string) => unknown; reattach: (sqlite: Sqlite, documentId: string, detached: unknown) => void };
  /** Extra edit guards run after the locked-status check (purchase orders). */
  assertEditable?: (sqlite: Sqlite, current: Row, documentId: string, options?: TradeSaveOptions) => void;
  /** Extra guard before a revision is created. */
  assertRevisable?: (sqlite: Sqlite, documentId: string) => void;
  /**
   * The first live document made from this one ("order SO-0004"), or null.
   * A linked revision can't be replaced (new revision / Make current) while it has one.
   */
  liveDownstream?: (sqlite: Sqlite, documentId: string) => string | null;
  /** No revisions (pro formas): deleting a draft removes it and nothing is restored. */
  withoutRevisions?: boolean;
  /**
   * Documents that point at this one only by reference (pro formas). They
   * follow the family's current revision: a new revision, Make current and
   * deleting a draft revision move them along. Deleting the document itself
   * just clears their link.
   */
  followers?: readonly DocumentReference[];
  /**
   * Cancelled documents can be deleted when nothing else refers to them: the
   * first reference that keeps one ("invoice INV-0004"), or null. Runs for
   * every revision in the family, inside the delete transaction.
   */
  referencedBy?: (sqlite: Sqlite, documentId: string) => string | null;
  /** A document closed by hand can be reopened (orders). */
  reopenable?: boolean;
};

function label(config: TradeDocumentConfig) {
  return config.label.charAt(0).toUpperCase() + config.label.slice(1);
}

function loadHeader(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string) {
  return sqlite.prepare(`SELECT * FROM ${config.table} WHERE id = ?`).get(documentId) as Row | undefined;
}

function requireHeader(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string) {
  const header = loadHeader(sqlite, config, documentId);
  if (!header) throw new Error(`${label(config)} not found.`);
  return header;
}

const rootColumn = (config: TradeDocumentConfig) => (config.revision.headerTable.includes("quote") ? "root_quote_id" : "root_order_id");
const isCurrentRevision = (header: Row) => header.is_latest_revision === null || header.is_latest_revision === undefined || Number(header.is_latest_revision) === 1;

/** Changes are made on the family's current revision only (a stale tab may still show an earlier one). */
function assertCurrentRevision(config: TradeDocumentConfig, header: Row) {
  if (header[config.statusColumn] === "superseded" || !isCurrentRevision(header)) {
    throw new Error(`${header[config.numberColumn]} has been replaced by a newer revision. Open the current revision instead.`);
  }
}

/** Every revision in a document's family (just the document when it has none). */
function familyIds(sqlite: Sqlite, config: TradeDocumentConfig, header: Row): string[] {
  if (config.withoutRevisions) return [header.id as string];
  const rootCol = rootColumn(config);
  const rootId = (header[rootCol] as string | null) || (header.id as string);
  return (sqlite.prepare(`SELECT id FROM ${config.table} WHERE ${rootCol} = ? OR id = ?`).all(rootId, rootId) as { id: string }[]).map((row) => row.id);
}

/** Before a document row is deleted (its lines cascade): what hangs off it by id only, its and its lines' custom field values and its template choice. */
/** A cancelled or deleted document no longer waits for approval: its pending request is withdrawn. */
function withdrawPendingApproval(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string) {
  if (!config.approval) return;
  sqlite.prepare("UPDATE approval_requests SET status = 'withdrawn', decided_at = COALESCE(decided_at, ?) WHERE entity_type = ? AND entity_id = ? AND status = 'pending'")
    .run(new Date().toISOString(), config.approval.entityType, documentId);
}

/** Returns the document's attachment files, to delete once the transaction has committed. */
function removeDocumentExtras(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string): string[] {
  withdrawPendingApproval(sqlite, config, documentId);
  sqlite.prepare(`DELETE FROM custom_field_values WHERE entity_id = ? OR entity_id IN (SELECT id FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?)`).run(documentId, documentId);
  sqlite.prepare("DELETE FROM document_template_choices WHERE document_type = ? AND document_id = ?").run(config.entityType.replace(/_/g, "-"), documentId);
  return detachDocumentAttachmentsInTransaction(sqlite, config.entityType, documentId);
}

function removeDocumentRow(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string): string[] {
  const files = removeDocumentExtras(sqlite, config, documentId);
  sqlite.prepare(`DELETE FROM ${config.table} WHERE id = ?`).run(documentId);
  return files;
}

/** Pro formas made for one revision now point at another. */
function moveFollowers(sqlite: Sqlite, config: TradeDocumentConfig, fromId: string, toId: string) {
  for (const follower of config.followers ?? []) {
    sqlite.prepare(`UPDATE ${follower.table} SET ${follower.column} = ? WHERE ${follower.column} = ?`).run(toId, fromId);
  }
}

/** Before a document is deleted: its pro formas just let go of it (they are never tied to it). */
function releaseFollowers(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string) {
  for (const follower of config.followers ?? []) {
    sqlite.prepare(`UPDATE ${follower.table} SET ${follower.column} = NULL WHERE ${follower.column} = ?`).run(documentId);
  }
}

/**
 * An order coming back as the current revision (Make current, or deleting
 * the draft that replaced it) takes its quote again: the quote must still be
 * live and, when only one order is allowed, free.
 */
function retakeSource(sqlite: Sqlite, config: TradeDocumentConfig, target: Row, restoredStatus: string) {
  const source = config.source;
  const sourceId = source ? (target[source.column] as string | null) : null;
  if (!source || !sourceId || restoredStatus === "cancelled") return;
  const rootCol = rootColumn(config);
  const rootId = (target[rootCol] as string | null) || (target.id as string);
  const parent = sqlite.prepare(`SELECT quote_number, document_status FROM ${source.table} WHERE id = ?`).get(sourceId) as { quote_number: string; document_status: string } | undefined;
  if (parent && ["cancelled", "superseded", "rejected"].includes(parent.document_status)) {
    throw new Error(`Its quote ${parent.quote_number} is ${parent.document_status}, so ${target[config.numberColumn]} can't be made current.`);
  }
  const other = sqlite
    .prepare(`SELECT ${config.numberColumn} AS number FROM ${config.table} WHERE ${source.column} = ? AND id <> ? AND (${rootCol} IS NULL OR ${rootCol} <> ?) AND id <> ? AND ${config.statusColumn} NOT IN ('cancelled', 'superseded') LIMIT 1`)
    .get(sourceId, target.id, rootId, rootId) as { number: string } | undefined;
  if (other && !source.allowSeveral) throw new Error(`Its quote ${parent?.quote_number ?? ""} is already linked to ${other.number}.`.replace("  ", " "));
  sqlite.prepare(`UPDATE ${source.table} SET document_status = 'accepted' WHERE id = ? AND document_status = 'sent'`).run(sourceId);
}

/**
 * Replaces a draft reference with the document's number when it is issued
 * (no-op once numbered). A new quote family takes the number as its base.
 */
function assignIssuedNumber(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string) {
  const number = assignFiscalNumberAtPosting(sqlite, config.numbering, documentId);
  if (config.newRevisionFamily) {
    sqlite.prepare(`UPDATE ${config.table} SET base_quote_number = ? WHERE id = ? AND COALESCE(revision_number, 0) = 0`).run(number, documentId);
  }
  return number;
}

/** After an order is deleted or cancelled, its quote is open again when no other live order uses it. */
function releaseSourceIfUnused(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string, sourceId: string | null | undefined) {
  const source = config.source;
  if (!source || !sourceId) return;
  const remaining = sqlite
    .prepare(`SELECT COUNT(*) as c FROM ${config.table} WHERE ${source.column} = ? AND id != ? AND ${config.statusColumn} NOT IN ('cancelled', 'superseded')`)
    .get(sourceId, documentId) as { c: number };
  // A live invoice made straight from the quote keeps it accepted too.
  if (remaining.c === 0 && !source.keptBy?.(sqlite, sourceId)) {
    sqlite.prepare(`UPDATE ${source.table} SET document_status = 'sent' WHERE id = ? AND document_status = 'accepted'`).run(sourceId);
  }
}

/**
 * A quote can start one order, or several (`allowSeveral`, both sides today):
 * only the party's own, current revision; an accepted one only when several
 * are allowed.
 */
function assertSourceLinkable(sqlite: Sqlite, config: TradeDocumentConfig, sourceId: string, partyId: string) {
  const source = config.source!;
  const status = (sqlite.prepare(`SELECT document_status FROM ${source.table} WHERE id = ?`).get(sourceId) as { document_status: string } | undefined)?.document_status;
  if (status === "cancelled" || (status === "accepted" && !source.allowSeveral)) throw new Error(source.invalidParentMessage);
  assertQuoteLinkable(sqlite, { table: source.table, id: sourceId, partyColumn: config.party.column, partyId });
}

/** Finds an upstream quote from the order's reference: the current revision, never a draft, rejected or dead quote. */
function resolveSourceFromReference(sqlite: Sqlite, config: TradeDocumentConfig, reference: string, partyId: string) {
  return findDocumentByReference(sqlite, reference, {
    table: config.source!.table,
    numberColumn: "quote_number",
    partyColumn: config.party.column,
    partyId,
    rootColumn: "root_quote_id",
    excludeStatuses: { column: "document_status", values: UNLINKABLE_QUOTE_STATUSES },
  });
}

/** Status a save leaves the document in, from its current status and the effective intent. */
function nextStatus(config: TradeDocumentConfig, currentStatus: string | null, intent: TradeSaveIntent) {
  if (currentStatus === config.statuses.open || intent === "issue") return config.statuses.open;
  if (config.approval && intent === "submit_approval") return config.approval.pendingStatus;
  return "draft";
}

function insertTradeLines(sqlite: Sqlite, config: TradeDocumentConfig, documentId: string, lines: StoredLine[]) {
  insertLineRows(sqlite, config.lines.table, lines, {
    id: (line) => line.id,
    [config.lines.parentColumn]: () => documentId,
    item_id: (line) => line.itemId || null,
    description: (line) => line.description,
    description_rich: storedFormattedDescription,
    quantity_micros: (line) => line.quantityMicros,
    unit_price_minor: (line) => line.unitPriceMinor,
    discount_type: (line) => line.discountType || "none",
    discount_value: (line) => line.discountValue || "0",
    tax_code_id: (line) => line.taxCodeId,
    project_id: (line) => line.projectId || null,
    net_amount_minor: (line) => line.netAmountMinor,
    tax_amount_minor: (line) => line.taxAmountMinor,
    gross_amount_minor: (line) => line.grossAmountMinor,
    ...documentDiscountLineColumns,
    position: (line) => line.lineIndex,
  });
  assignLineUnitsSql(sqlite as never, config.lines.table as LineTable, documentId);
}

/**
 * Creates (no `documentId`) or updates a document with freshly calculated
 * lines. Requires create/edit (plus approve when saving with "issue"); a
 * maker-checker document checks only create/edit up front because the
 * approval policy decides whether the save issues, and an approval-bypassing
 * save (an approver acting on a pending request) requires approve.
 */
export function saveTradeDocument(
  config: TradeDocumentConfig,
  businessId: string,
  userId: string,
  input: Record<string, unknown>,
  intent: TradeSaveIntent,
  documentId?: string,
  options?: TradeSaveOptions,
) {
  if (options?.bypassApprovalPolicy) {
    assertMutationPermission(businessId, userId, config.module, "approve");
  } else {
    assertSavePermission(businessId, userId, config.module, documentId, config.approval ? "draft" : intent);
  }
  const data = config.schema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const { sqlite } = context;
  const partyId = data[config.party.field] as string;
  const party = sqlite.prepare(`SELECT is_active, default_currency_code FROM ${config.party.table} WHERE id = ?`).get(partyId) as
    | { is_active: number; default_currency_code: string | null }
    | undefined;
  const linked = data as Record<string, unknown>;
  const kept = keptRecords(sqlite, [
    [config.table as KeptFrom[0], documentId],
    ["sales_quotes", linked.salesQuoteId as string], ["sales_orders", linked.salesOrderId as string],
    ["purchase_quotes", linked.purchaseQuoteId as string], ["purchase_orders", linked.purchaseOrderId as string],
  ]);
  if (!party || (!party.is_active && !kept.partyIds.includes(partyId))) throw new Error(config.party.inactiveMessage);
  const rate = resolveRateSnapshot(sqlite, {
    currencyCode: (input.currencyCode as string | undefined) ?? party.default_currency_code ?? data.currencyCode!,
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    relevantDate: data.date,
    // Nothing is posted, so it can wait for its rate (not while an amount decides who has to approve it).
    draft: !config.approval || intent === "draft",
  });
  validateProjectReferences(sqlite, { headerProjectId: data.projectId, lineProjectIds: data.lines.map((line) => line.projectId), keptProjectIds: kept.projectIds });
  // Quotes and orders never post: their lines carry no ledger account.
  const lines = calculateLines(sqlite, data.lines as never, rate.currencyMinorUnit, {
    ...config.lines.calculation,
    supportItems: true,
    accountFieldOnLine: config.lines.calculation.taxDirection === "sales" ? "salesAccountId" : "expenseAccountId",
    requireAccount: false,
    amountsIncludeTax: data.amountsIncludeTax,
    documentDiscount: documentDiscountOf(data),
  });
  const amounts = totalsForLines(lines);
  const base = convertDocumentLinesToBase(lines, rate);
  const now = new Date().toISOString();
  const id = documentId ?? randomUUID();
  let number = "";
  const source = config.source;
  // Sales orders link their quote only through the quote field: their reference is the customer's PO number.
  const resolvedSourceId = source
    ? (data[source.field] as string) || (source.linkFromReference === false ? null : resolveSourceFromReference(sqlite, config, data.reference, partyId))
    : null;
  const approvalRequired =
    config.approval && intent !== "draft" && !options?.bypassApprovalPolicy
      ? evaluateApprovalRequirement(businessId, userId, config.approval.entityType, base.baseTotalMinor, sqlite).requiresApproval
      : false;
  const effectiveIntent: TradeSaveIntent =
    !config.approval || intent === "draft" ? intent : intent === "submit_approval" || approvalRequired ? "submit_approval" : "issue";
  let finalStatus = "draft";

  const header: ColumnValues = {
    [config.party.column]: partyId,
    project_id: data.projectId || null,
    [config.dateColumn]: data.date,
    [config.expected.column]: (data[config.expected.field] as string) || config.expected.empty,
    reference: data.reference || null,
    amounts_include_tax: data.amountsIncludeTax ? 1 : 0,
    ...documentDiscountHeaderValues(documentDiscountOf(data), lines, data.amountsIncludeTax),
    subtotal_minor: amounts.subtotalMinor,
    tax_minor: amounts.taxMinor,
    total_minor: amounts.totalMinor,
    currency_code: rate.currencyCode,
    exchange_rate_to_base: rate.exchangeRateToBase,
    exchange_rate_date: rate.exchangeRateDate,
    exchange_rate_source: rate.exchangeRateSource,
    base_subtotal_minor: base.baseSubtotalMinor,
    base_tax_minor: base.baseTaxMinor,
    base_total_minor: base.baseTotalMinor,
    notes: data.notes || null,
    ...documentSectionColumns(data),
    ...config.extraHeader?.(data),
  };

  let releaseAfterUpdate: string | null = null;
  runImmediateTransaction(sqlite, () => {
    let oldLineIds: string[] = [];
    let detachedLinks: unknown;
    if (documentId) {
      oldLineIds = (sqlite.prepare(`SELECT id FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?`).all(documentId) as { id: string }[]).map((row) => row.id);
      const current = requireHeader(sqlite, config, documentId);
      assertUnchanged(sqlite, config.table, documentId, data.version as string | undefined, config.label);
      if (config.messages.lockedStatuses.includes(current[config.statusColumn] as string)) throw new Error(config.messages.notEditable);
      assertCurrentRevision(config, current);
      config.assertEditable?.(sqlite, current, documentId, options);
      number = current[config.numberColumn] as string;
      // A closed document being edited keeps its status (afterSave decides it again).
      finalStatus = config.editClosed && current[config.statusColumn] === config.statuses.closed
        ? config.statuses.closed
        : nextStatus(config, current[config.statusColumn] as string, effectiveIntent);
      if (finalStatus === config.statuses.open) assertMutationPermission(businessId, userId, config.module, "approve");
      const values: ColumnValues = { ...header, [config.statusColumn]: finalStatus, updated_at: now };
      const previousSourceId = source ? ((current[source.column] as string | null) ?? null) : null;
      if (source) {
        values[source.column] = resolvedSourceId || (source.field in input ? null : previousSourceId) || null;
        // A new quote, or the kept quote for a different party, is checked.
        const storedSourceId = values[source.column] as string | null;
        if (storedSourceId && (storedSourceId !== previousSourceId || current[config.party.column] !== partyId)) assertSourceLinkable(sqlite, config, storedSourceId, partyId);
        if (previousSourceId && values[source.column] !== previousSourceId) releaseAfterUpdate = previousSourceId;
      }
      if (config.timestamps) {
        values[config.timestamps.issued] = { sql: `CASE WHEN ? = '${config.statuses.open}' THEN COALESCE(${config.timestamps.issued}, ?) ELSE ${config.timestamps.issued} END`, params: [finalStatus, now] };
      }
      updateRow(sqlite, config.table, documentId, values);
      if (finalStatus === config.statuses.open) number = assignIssuedNumber(sqlite, config, documentId);
      detachedLinks = config.lineLinks?.detach(sqlite, documentId);
      sqlite.prepare(`DELETE FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?`).run(documentId);
    } else {
      finalStatus = nextStatus(config, null, effectiveIntent);
      // A draft gets a draft reference; the number is assigned when it is issued.
      const issuedNow = finalStatus === config.statuses.open;
      assertDocumentCapacity(businessId, sqlite, config.table);
      number = allocateDocumentNumber(sqlite, config.numbering, issuedNow);
      if (config.approval && finalStatus === config.statuses.open) assertMutationPermission(businessId, userId, config.module, "approve");
      if (resolvedSourceId) assertSourceLinkable(sqlite, config, resolvedSourceId, partyId);
      const values: ColumnValues = { id, [config.numberColumn]: number, draft_number: issuedNow ? null : number };
      if (config.newRevisionFamily) Object.assign(values, { base_quote_number: number, root_quote_id: id, revision_number: 0, is_latest_revision: 1 });
      Object.assign(values, header, { [config.statusColumn]: finalStatus, created_by: userId, created_at: now, updated_at: now });
      if (source) values[source.column] = resolvedSourceId || null;
      if (config.timestamps) {
        Object.assign(values, {
          [config.timestamps.issued]: finalStatus === config.statuses.open ? now : null,
          [config.timestamps.closed]: null,
          [config.timestamps.cancelled]: null,
        });
      }
      insertRow(sqlite, config.table, values);
    }
    markDocumentImagesUsed(sqlite, header.content_sections as string | null);
    insertTradeLines(sqlite, config, id, lines);
    if (detachedLinks !== undefined) config.lineLinks?.reattach(sqlite, id, detachedLinks);
    saveLineCustomFieldValuesInTransaction(sqlite, config.lines.customFieldEntity, lines.map((line) => ({ lineId: line.id, customFields: line.customFields })), oldLineIds);
    saveDocumentExtrasInTransaction(
      sqlite,
      {
        documentType: config.entityType.replace(/_/g, "-"),
        documentId: id,
        customFieldEntity: config.entityType,
        // An order made from a quote keeps the quote's template.
        sources: config.source ? [{ documentType: config.source.table.replace(/s$/, "").replace(/_/g, "-"), documentId: resolvedSourceId || undefined }] : [],
      },
      { customFields: data.customFields },
    );

    if (config.approval && finalStatus === config.approval.pendingStatus) {
      recordPendingApprovalInTransaction(sqlite, {
        businessId,
        userId,
        entityType: config.approval.entityType,
        entityId: id,
        entityNumber: number,
        amountMinor: amounts.totalMinor,
        baseAmountMinor: base.baseTotalMinor,
        currencyCode: rate.currencyCode,
        targetIntent: "issue",
      });
    }
    if (source && resolvedSourceId) {
      sqlite.prepare(`UPDATE ${source.table} SET document_status = 'accepted' WHERE id = ? AND document_status = 'sent'`).run(resolvedSourceId);
    }
    if (releaseAfterUpdate) releaseSourceIfUnused(sqlite, config, id, releaseAfterUpdate);
    config.afterSave?.(sqlite, id);
  });

  const details: Record<string, unknown> = { [config.numberDetailKey]: number, totalMinor: amounts.totalMinor, currency: rate.currencyCode, [config.party.field]: partyId };
  let action: string;
  let verb: string;
  if (config.approval) {
    const issued = finalStatus === config.statuses.open;
    action = issued ? "posted" : documentId ? "updated" : "created";
    verb = issued ? "Issued" : finalStatus === config.approval.pendingStatus ? "Submitted for approval" : documentId ? "Updated" : "Created draft";
    details.status = finalStatus;
  } else {
    action = intent === "issue" ? "posted" : documentId ? "updated" : "created";
    verb = intent === "issue" ? config.activity.saveIssueVerb : documentId ? "Updated" : "Created";
  }
  recordActivity(businessId, {
    userId,
    action,
    entityType: config.entityType,
    entityId: id,
    entityNumber: number,
    summary: `${verb} ${config.label} ${number}${typedRateNote(rate)}`,
    details,
    sqlite,
  });
  return id;
}

/** Sets a document's status (and optional timestamp column) and logs the transition. */
function applyStatusChange(
  config: TradeDocumentConfig,
  businessId: string,
  sqlite: Sqlite,
  userId: string,
  header: Row,
  change: { status: string; timestampColumn?: string; action: string; verb: string },
) {
  const documentId = header.id as string;
  const now = new Date().toISOString();
  const values: ColumnValues = { [config.statusColumn]: change.status };
  if (change.timestampColumn) values[change.timestampColumn] = now;
  values.updated_at = now;
  updateRow(sqlite, config.table, documentId, values);
  const number = header[config.numberColumn] as string;
  recordActivity(businessId, {
    userId,
    action: change.action,
    entityType: config.entityType,
    entityId: documentId,
    entityNumber: number,
    summary: `${change.verb} ${config.label} ${number}`,
    details: { [config.numberDetailKey]: number, previousStatus: header[config.statusColumn], newStatus: change.status },
    sqlite,
  });
}

/**
 * draft → open. Requires approve; a maker-checker document goes to pending
 * approval instead when the policy (or `submit_approval`) asks for it, which
 * requires edit.
 */
export function issueTradeDocument(
  config: TradeDocumentConfig,
  businessId: string,
  userId: string,
  documentId: string,
  intent: "issue" | "submit_approval" = "issue",
): string {
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = requireHeader(sqlite, config, documentId);
  const forApproval = Boolean(config.approval) && (
    intent === "submit_approval" ||
    evaluateApprovalRequirement(businessId, userId, config.approval!.entityType, header.base_total_minor as number, sqlite).requiresApproval);
  assertPostDraftPermission(businessId, userId, config.module, forApproval);
  if (header[config.statusColumn] !== "draft") throw new Error(config.messages.issueOnlyDraft);
  assertCurrentRevision(config, header);

  if (config.approval && forApproval) {
    const approval = config.approval;
    const now = new Date().toISOString();
    sqlite.transaction(() => {
      updateRow(sqlite, config.table, documentId, { [config.statusColumn]: approval.pendingStatus, updated_at: now });
      recordPendingApprovalInTransaction(sqlite, {
        businessId,
        userId,
        entityType: approval.entityType,
        entityId: documentId,
        entityNumber: header[config.numberColumn] as string,
        amountMinor: header.total_minor as number,
        baseAmountMinor: header.base_total_minor as number,
        currencyCode: header.currency_code as string,
        targetIntent: "issue",
      });
    }).immediate();
    return approval.pendingStatus;
  }

  runImmediateTransaction(sqlite, () => {
    const number = assignIssuedNumber(sqlite, config, documentId);
    applyStatusChange(config, businessId, sqlite, userId, { ...header, [config.numberColumn]: number }, {
      status: config.statuses.open,
      timestampColumn: config.timestamps?.issued,
      action: "posted",
      verb: config.activity.issueVerb,
    });
  });
  return config.statuses.open;
}

/** open → closed (accepted / completed / closed). Requires edit. */
export function closeTradeDocument(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, config.module, "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = requireHeader(sqlite, config, documentId);
  assertCurrentRevision(config, header);
  if (header[config.statusColumn] !== config.statuses.open) throw new Error(config.messages.closeOnlyOpen);
  applyStatusChange(config, businessId, sqlite, userId, header, {
    status: config.statuses.closed,
    timestampColumn: config.timestamps?.closed,
    action: "posted",
    verb: config.activity.closeVerb,
  });
}

/** Closed by hand, not by its invoices covering it (orders). */
function closedByHand(config: TradeDocumentConfig, header: Row) {
  return header[config.statusColumn] === config.statuses.closed && !Number(header.completed_by_invoicing ?? header.closed_by_invoicing ?? 0);
}

/** closed → open, for an order closed by hand. Requires edit, like closing. */
export function reopenTradeDocument(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, config.module, "edit");
  if (!config.reopenable) throw new Error(`A ${config.label} can't be reopened.`);
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = requireHeader(sqlite, config, documentId);
  assertCurrentRevision(config, header);
  if (!closedByHand(config, header)) throw new Error(`Only a ${config.label} closed by hand can be reopened.`);
  runImmediateTransaction(sqlite, () => {
    applyStatusChange(config, businessId, sqlite, userId, header, { status: config.statuses.open, action: "updated", verb: "Reopened" });
    if (config.timestamps) sqlite.prepare(`UPDATE ${config.table} SET ${config.timestamps.closed} = NULL WHERE id = ?`).run(documentId);
    // Its invoices may already cover it: then it stays closed (now marked as closed by its invoices).
    config.afterSave?.(sqlite, documentId);
    const status = (sqlite.prepare(`SELECT ${config.statusColumn} AS status FROM ${config.table} WHERE id = ?`).get(documentId) as { status: string }).status;
    if (status !== config.statuses.open) throw new Error(`${header[config.numberColumn]} is ${config.module === "purchases" ? "billed" : "invoiced"} in full, so it stays ${config.activity.closeVerb.toLowerCase()}.`);
  });
}

/** Any status but closed → cancelled; an order closed by hand too, when nothing was made from it. Requires delete. */
export function cancelTradeDocument(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, config.module, "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = requireHeader(sqlite, config, documentId);
  const status = header[config.statusColumn];
  if (status === "cancelled") throw new Error(`${label(config)} has already been cancelled.`);
  assertCurrentRevision(config, header);
  if (status === config.statuses.closed && !(config.reopenable && closedByHand(config, header))) throw new Error(config.messages.cancelClosed);
  const linked = config.liveDownstream?.(sqlite, documentId);
  if (linked) throw new Error(`${label(config)} ${header[config.numberColumn]} is linked to ${linked}. Void or delete it before cancelling.`);
  runImmediateTransaction(sqlite, () => {
    applyStatusChange(config, businessId, sqlite, userId, header, {
      status: "cancelled",
      timestampColumn: config.timestamps?.cancelled,
      action: "voided",
      verb: "Cancelled",
    });
    withdrawPendingApproval(sqlite, config, documentId);
    if (config.source) releaseSourceIfUnused(sqlite, config, documentId, header[config.source.column] as string | null);
  });
}

/**
 * Deletes a draft, or a cancelled document nothing refers to (with all its
 * revisions). Deleting a draft revision brings back the revision it replaced,
 * and moves its pro formas back there. For orders the source quote returns to
 * "sent" when no other live order still references it. Requires delete.
 */
export function deleteTradeDocument(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, config.module, "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const source = config.source;
  let number = "";
  let status = "";
  let restoredNumber = "";
  const filesToRemove: string[] = [];
  runImmediateTransaction(sqlite, () => {
    const header = requireHeader(sqlite, config, documentId);
    number = header[config.numberColumn] as string;
    status = header[config.statusColumn] as string;
    const sourceId = source ? ((header[source.column] as string | null) ?? null) : null;
    if (status === "cancelled") {
      assertCurrentRevision(config, header);
      const ids = familyIds(sqlite, config, header);
      for (const id of ids) {
        const reference = config.referencedBy?.(sqlite, id);
        if (reference) throw new Error(`${label(config)} ${number} is referred to by ${reference}, so it can't be deleted.`);
      }
      for (const id of ids) releaseFollowers(sqlite, config, id);
      for (const id of ids) filesToRemove.push(...removeDocumentRow(sqlite, config, id));
    } else if (status !== "draft") {
      throw new Error(`Only a draft or cancelled ${config.label} can be deleted.`);
    } else if (config.withoutRevisions) {
      const reference = config.referencedBy?.(sqlite, documentId);
      if (reference) throw new Error(`${label(config)} ${number} is referred to by ${reference}, so it can't be deleted.`);
      releaseFollowers(sqlite, config, documentId);
      filesToRemove.push(...removeDocumentRow(sqlite, config, documentId));
    } else {
      const restoredId = deleteDraftRevision(sqlite, config.revision, documentId, (restoredId) => {
        if (restoredId) moveFollowers(sqlite, config, documentId, restoredId);
        else releaseFollowers(sqlite, config, documentId);
        filesToRemove.push(...removeDocumentExtras(sqlite, config, documentId));
      });
      const restored = restoredId ? loadHeader(sqlite, config, restoredId) : undefined;
      if (restored) {
        restoredNumber = restored[config.numberColumn] as string;
        retakeSource(sqlite, config, restored, restored[config.statusColumn] as string);
      }
    }
    releaseSourceIfUnused(sqlite, config, documentId, sourceId);
  });
  removeStoredFiles(paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: config.entityType,
    entityId: documentId,
    entityNumber: number,
    summary: `Deleted ${status === "cancelled" ? "cancelled" : "draft"} ${config.label} ${number}${restoredNumber ? ` (${restoredNumber} is current again)` : ""}`,
    details: { [config.numberDetailKey]: number, previousStatus: status, ...(restoredNumber ? { restored: restoredNumber } : {}) },
    sqlite,
  });
}

/** Copies a document into a new draft revision. Requires create. */
export function createTradeDocumentRevision(config: TradeDocumentConfig, businessId: string, userId: string, sourceDocumentId: string): string {
  assertMutationPermission(businessId, userId, config.module, "create");
  if (config.withoutRevisions) throw new Error(`A ${config.label} has no revisions: edit it instead.`);
  const { sqlite } = getBusinessDb(businessId, userId);
  const source = requireHeader(sqlite, config, sourceDocumentId);
  const status = source[config.statusColumn] as string;
  const number = source[config.numberColumn] as string;
  if (status === "draft") throw new Error(`Issue the ${config.label} before creating a revision; a draft can be edited directly.`);
  if (status === "cancelled") throw new Error(`A cancelled ${config.label} cannot be revised.`);
  if (status === "superseded" || !isCurrentRevision(source)) throw new Error(`Only the current revision can be revised. Make ${number} current first.`);
  config.assertRevisable?.(sqlite, sourceDocumentId);
  const linked = config.liveDownstream?.(sqlite, sourceDocumentId);
  // An order can always be edited; a quote with an order can't.
  if (linked) throw new Error(`${label(config)} ${number} is linked to ${linked}. ${config.editClosed ? "Edit the order instead." : "Cancel or delete it before creating a revision."}`);
  // A revision is a new row of the same type: it counts toward the plan's cap.
  assertDocumentCapacity(businessId, sqlite, config.table);
  const newId = runImmediateTransaction(sqlite, () => {
    const newId = createDocumentRevision(sqlite, config.revision, userId, sourceDocumentId);
    const documentType = config.entityType.replace(/_/g, "-");
    // A revision is a copy: it keeps the template and the document's own PDF field choices.
    recordDocumentTemplateInTransaction(sqlite, documentType, newId, [{ documentType, documentId: sourceDocumentId }], { copyFieldOverrides: true });
    dateRevisionToday(sqlite, config, newId, source);
    // The new draft starts afresh: no issue/close time or close-by-invoicing mark of the revision it copies.
    if (config.timestamps) {
      sqlite.prepare(`UPDATE ${config.table} SET ${config.timestamps.issued} = NULL, ${config.timestamps.closed} = NULL, ${config.timestamps.cancelled} = NULL WHERE id = ?`).run(newId);
    }
    for (const flag of ["completed_by_invoicing", "closed_by_invoicing"]) {
      if (flag in source) sqlite.prepare(`UPDATE ${config.table} SET ${flag} = 0 WHERE id = ?`).run(newId);
    }
    moveFollowers(sqlite, config, sourceDocumentId, newId);
    return newId;
  });
  const revision = sqlite
    .prepare(`SELECT ${config.numberColumn} AS number, revision_number FROM ${config.table} WHERE id = ?`)
    .get(newId) as { number: string; revision_number: number } | undefined;
  if (revision) {
    recordActivity(businessId, {
      userId,
      action: "created",
      entityType: config.entityType,
      entityId: newId,
      entityNumber: revision.number,
      summary: `Created revision ${revision.revision_number} (${revision.number}) from ${config.activity.revisionSource}`,
      details: { [config.numberDetailKey]: revision.number, revisionNumber: revision.revision_number, [config.activity.revisionSourceIdKey]: sourceDocumentId },
      sqlite,
    });
  }
  return newId;
}

/**
 * A new revision is dated the day it is made (the original date stays on the
 * first revision and is printed beside it). A quote keeps its validity period.
 */
function dateRevisionToday(sqlite: Sqlite, config: TradeDocumentConfig, revisionId: string, source: Row) {
  const sourceDate = source[config.dateColumn] as string | null;
  // Never earlier than the revision it replaces (e.g. a quote dated ahead).
  const today = sourceDate && sourceDate > getBusinessTodayIso() ? sourceDate : getBusinessTodayIso();
  const expiry = source.expiry_date as string | null | undefined;
  const days = expiry && sourceDate ? Math.round((Date.parse(expiry) - Date.parse(sourceDate)) / 86_400_000) : NaN;
  if (Number.isFinite(days)) {
    const shifted = addDaysIso(today, Math.max(days, 0));
    sqlite.prepare(`UPDATE ${config.table} SET ${config.dateColumn} = ?, expiry_date = ? WHERE id = ?`).run(today, shifted, revisionId);
  } else {
    sqlite.prepare(`UPDATE ${config.table} SET ${config.dateColumn} = ? WHERE id = ?`).run(today, revisionId);
  }
}

/**
 * For a revision (R1 and later): the date of the original document (R0) and
 * this revision's own date. Earlier revisions in between are not listed; the
 * revision number already says how many there were. Null for an original.
 */
export function tradeDocumentRevisionDates(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string): { originalDate: string; revisedDate: string } | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const current = loadHeader(sqlite, config, documentId);
  if (!current || !Number(current.revision_number)) return null;
  const rootId = current[rootColumn(config)] as string | null;
  const root = rootId ? (sqlite.prepare(`SELECT ${config.dateColumn} AS date FROM ${config.table} WHERE id = ?`).get(rootId) as { date: string } | undefined) : undefined;
  if (!root?.date) return null;
  return { originalDate: root.date, revisedDate: current[config.dateColumn] as string };
}

/** All revisions in a document's family, newest first. */
export function listTradeDocumentRevisions(config: TradeDocumentConfig, businessId: string, userId: string, documentId: string, dateAlias: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const current = loadHeader(sqlite, config, documentId);
  if (!current) return [];
  const rootCol = rootColumn(config);
  const rootId = (current[rootCol] as string | null) || (current.id as string);
  const status = config.statusColumn === "document_status" ? "document_status" : `${config.statusColumn} as document_status`;
  const date = config.dateColumn === dateAlias ? dateAlias : `${config.dateColumn} as ${dateAlias}`;
  return sqlite.prepare(`
    SELECT id, ${config.numberColumn}, revision_number, is_latest_revision, ${status}, total_minor, currency_code, ${date}, created_at
    FROM ${config.table}
    WHERE ${rootCol} = ? OR id = ?
    ORDER BY revision_number DESC
  `).all(rootId, rootId);
}

/**
 * Makes an earlier (superseded) revision the current one again, e.g. when the
 * customer prefers R1 over R2. The replaced revision stays in history as
 * superseded and keeps its number, so the next revision continues the series.
 * The earlier revision gets back the status it had when it was superseded.
 * Requires edit.
 */
export function makeTradeDocumentRevisionCurrent(config: TradeDocumentConfig, businessId: string, userId: string, revisionId: string) {
  assertMutationPermission(businessId, userId, config.module, "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const statusCol = config.statusColumn;
  const rootCol = rootColumn(config);
  const revisable = [config.statuses.open, config.statuses.closed, "rejected"];
  let replaced = "";
  let restoredStatus = "";
  const target = runImmediateTransaction(sqlite, () => {
    const target = requireHeader(sqlite, config, revisionId);
    if (target[statusCol] !== "superseded" || isCurrentRevision(target)) {
      throw new Error(`Only an earlier, superseded revision can be made current.`);
    }
    const rootId = (target[rootCol] as string | null) || (target.id as string);
    const current = sqlite
      .prepare(`SELECT * FROM ${config.table} WHERE (${rootCol} = ? OR id = ?) AND id != ? AND COALESCE(is_latest_revision, 1) = 1`)
      .get(rootId, rootId, revisionId) as Row | undefined;
    if (current) {
      const currentNumber = current[config.numberColumn] as string;
      const currentStatus = current[statusCol] as string;
      if (currentStatus === "draft") throw new Error(`Delete the draft revision ${currentNumber} first.`);
      if (config.approval && currentStatus === config.approval.pendingStatus) {
        throw new Error(`${currentNumber} is pending approval. Withdraw or reject it first.`);
      }
      const linked = config.liveDownstream?.(sqlite, current.id as string);
      if (linked) throw new Error(`${currentNumber} is linked to ${linked}. Void, cancel or delete it first.`);
      const now = new Date().toISOString();
      const live = revisable.includes(currentStatus);
      sqlite.prepare(`
        UPDATE ${config.table}
        SET is_latest_revision = 0,
            superseded_from_status = ?,
            ${statusCol} = ?,
            updated_at = ?
        WHERE id = ?
      `).run(live ? currentStatus : current.superseded_from_status ?? null, live ? "superseded" : currentStatus, now, current.id);
      replaced = currentNumber;
    }
    restoredStatus = (target.superseded_from_status as string | null) || config.statuses.open;
    // Bringing back an issued document is like issuing it.
    if (restoredStatus === config.statuses.open) assertMutationPermission(businessId, userId, config.module, "approve");
    retakeSource(sqlite, config, target, restoredStatus);
    if (current) moveFollowers(sqlite, config, current.id as string, revisionId);
    sqlite.prepare(`
      UPDATE ${config.table}
      SET is_latest_revision = 1, superseded_from_status = NULL, ${statusCol} = ?, updated_at = ?
      WHERE id = ?
    `).run(restoredStatus, new Date().toISOString(), revisionId);
    return target;
  });
  const number = target[config.numberColumn] as string;
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: config.entityType,
    entityId: revisionId,
    entityNumber: number,
    summary: `Made revision ${number} current${replaced ? ` (replacing ${replaced})` : ""}`,
    details: { [config.numberDetailKey]: number, revisionNumber: target.revision_number, replaced, newStatus: restoredStatus },
    sqlite,
  });
  return restoredStatus;
}
